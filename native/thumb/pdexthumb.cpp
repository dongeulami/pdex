// pdex thumbnail handler for Windows Explorer.
// Renders the first page of a PDF with Windows.Data.Pdf (built into Windows 10/11) and puts the
// pdex badge in the bottom-right corner. Registered per-user by the installer (see build/installer.nsh).
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shlwapi.h>
#include <thumbcache.h>
#include <wincodec.h>
#include <unknwn.h>
#include <atomic>
#include <thread>
#include <vector>
#include <algorithm>
#include <cmath>
#include <winrt/base.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Storage.Streams.h>
#include <winrt/Windows.Data.Pdf.h>
#include <winrt/Windows.UI.h>
#include "badge.h"   // BADGE_W x BADGE_H premultiplied BGRA

#pragma comment(lib, "shlwapi.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "windowscodecs.lib")
#pragma comment(lib, "windowsapp.lib")

// {7B3F2A61-6C1D-4E8B-9A57-3D2E8F1C4B90}
static const CLSID CLSID_PdexThumb = { 0x7b3f2a61, 0x6c1d, 0x4e8b, { 0x9a, 0x57, 0x3d, 0x2e, 0x8f, 0x1c, 0x4b, 0x90 } };
static std::atomic<long> g_refs{ 0 };

using namespace winrt;
using namespace winrt::Windows::Storage::Streams;
using namespace winrt::Windows::Data::Pdf;

struct Pixels { UINT w = 0, h = 0; std::vector<BYTE> bgra; };   // premultiplied BGRA, top-down

// ---- render page 1 -> PNG bytes (runs on its own MTA thread: .get() must not block an STA)
static HRESULT RenderFirstPage(const std::vector<BYTE>& pdf, UINT box, std::vector<BYTE>& png) {
  HRESULT hr = E_FAIL;
  std::thread t([&] {
    try {
      init_apartment(apartment_type::multi_threaded);
      InMemoryRandomAccessStream in;
      {
        DataWriter w(in);
        w.WriteBytes(array_view<const uint8_t>(pdf.data(), pdf.data() + pdf.size()));
        w.StoreAsync().get(); w.FlushAsync().get(); w.DetachStream();
      }
      in.Seek(0);
      PdfDocument doc = PdfDocument::LoadFromStreamAsync(in).get();
      if (doc.PageCount() == 0) return;
      PdfPage page = doc.GetPage(0);
      auto sz = page.Size();   // DIPs, rotation applied
      if (sz.Width <= 0 || sz.Height <= 0) return;
      double k = (double)box / std::max(sz.Width, sz.Height);
      PdfPageRenderOptions opt;
      opt.DestinationWidth((uint32_t)std::max(1.0, std::round(sz.Width * k)));
      opt.DestinationHeight((uint32_t)std::max(1.0, std::round(sz.Height * k)));
      opt.BackgroundColor({ 255, 255, 255, 255 });
      InMemoryRandomAccessStream out;
      page.RenderToStreamAsync(out, opt).get();   // PNG by default
      uint32_t n = (uint32_t)out.Size();
      out.Seek(0);
      DataReader r(out);
      r.LoadAsync(n).get();
      png.resize(n);
      r.ReadBytes(array_view<uint8_t>(png.data(), png.data() + n));
      hr = S_OK;
      uninit_apartment();
    } catch (...) { hr = E_FAIL; }
  });
  t.join();
  return hr;
}

static HRESULT DecodePng(IWICImagingFactory* f, const std::vector<BYTE>& png, Pixels& px) {
  com_ptr<IStream> s; s.attach(SHCreateMemStream(png.data(), (UINT)png.size()));
  if (!s) return E_OUTOFMEMORY;
  com_ptr<IWICBitmapDecoder> dec; HRESULT hr = f->CreateDecoderFromStream(s.get(), nullptr, WICDecodeMetadataCacheOnDemand, dec.put());
  if (FAILED(hr)) return hr;
  com_ptr<IWICBitmapFrameDecode> fr; hr = dec->GetFrame(0, fr.put()); if (FAILED(hr)) return hr;
  com_ptr<IWICFormatConverter> cv; hr = f->CreateFormatConverter(cv.put()); if (FAILED(hr)) return hr;
  hr = cv->Initialize(fr.get(), GUID_WICPixelFormat32bppPBGRA, WICBitmapDitherTypeNone, nullptr, 0, WICBitmapPaletteTypeCustom);
  if (FAILED(hr)) return hr;
  cv->GetSize(&px.w, &px.h);
  px.bgra.resize((size_t)px.w * px.h * 4);
  return cv->CopyPixels(nullptr, px.w * 4, (UINT)px.bgra.size(), px.bgra.data());
}

static HRESULT ScaledBadge(IWICImagingFactory* f, UINT size, Pixels& out) {
  com_ptr<IWICBitmap> bmp;
  HRESULT hr = f->CreateBitmapFromMemory(BADGE_W, BADGE_H, GUID_WICPixelFormat32bppPBGRA, BADGE_W * 4, sizeof(BADGE), (BYTE*)BADGE, bmp.put());
  if (FAILED(hr)) return hr;
  com_ptr<IWICBitmapScaler> sc; hr = f->CreateBitmapScaler(sc.put()); if (FAILED(hr)) return hr;
  hr = sc->Initialize(bmp.get(), size, size, WICBitmapInterpolationModeHighQualityCubic);
  if (FAILED(hr)) hr = sc->Initialize(bmp.get(), size, size, WICBitmapInterpolationModeFant);
  if (FAILED(hr)) return hr;
  out.w = out.h = size; out.bgra.resize((size_t)size * size * 4);
  return sc->CopyPixels(nullptr, size * 4, (UINT)out.bgra.size(), out.bgra.data());
}

static void Over(Pixels& dst, const Pixels& src, int x0, int y0) {
  for (UINT y = 0; y < src.h; y++) {
    int dy = y0 + (int)y; if (dy < 0 || dy >= (int)dst.h) continue;
    for (UINT x = 0; x < src.w; x++) {
      int dx = x0 + (int)x; if (dx < 0 || dx >= (int)dst.w) continue;
      const BYTE* s = &src.bgra[((size_t)y * src.w + x) * 4];
      BYTE* d = &dst.bgra[((size_t)dy * dst.w + dx) * 4];
      UINT ia = 255 - s[3];
      for (int c = 0; c < 4; c++) d[c] = (BYTE)std::min<UINT>(255, s[c] + (d[c] * ia + 127) / 255);
    }
  }
}

// Exposed for the test tool: full pipeline into premultiplied BGRA
extern "C" HRESULT PdexRenderThumb(const BYTE* data, UINT len, UINT cx, UINT* w, UINT* h, BYTE* buf, UINT bufLen);

static HRESULT MakeThumb(const std::vector<BYTE>& pdf, UINT cx, Pixels& page) {
  if (cx < 8) cx = 8;
  std::vector<BYTE> png;
  HRESULT hr = RenderFirstPage(pdf, cx, png);
  if (FAILED(hr)) return hr;
  com_ptr<IWICImagingFactory> f;
  hr = CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(f.put()));
  if (FAILED(hr)) return hr;
  hr = DecodePng(f.get(), png, page); if (FAILED(hr)) return hr;
  // badge in the bottom-right corner, sized to the page, skipped on tiny thumbnails
  UINT side = std::min(page.w, page.h);
  if (cx >= 32 && side >= 24) {
    UINT bs = std::clamp<UINT>((UINT)std::lround(side * 0.32), 14, 160);
    Pixels badge;
    if (SUCCEEDED(ScaledBadge(f.get(), bs, badge))) {
      int m = (int)std::lround(bs * 0.02);   // the badge art carries its own margin/shadow
      Over(page, badge, (int)page.w - (int)bs - m, (int)page.h - (int)bs - m);
    }
  }
  return S_OK;
}

extern "C" HRESULT PdexRenderThumb(const BYTE* data, UINT len, UINT cx, UINT* w, UINT* h, BYTE* buf, UINT bufLen) {
  std::vector<BYTE> pdf(data, data + len);
  Pixels px; HRESULT hr = MakeThumb(pdf, cx, px);
  if (FAILED(hr)) return hr;
  *w = px.w; *h = px.h;
  if (bufLen < px.bgra.size()) return E_NOT_SUFFICIENT_BUFFER;
  memcpy(buf, px.bgra.data(), px.bgra.size());
  return S_OK;
}

// ---- COM object
class ThumbProvider : public IInitializeWithStream, public IThumbnailProvider {
  std::atomic<long> m_ref{ 1 };
  std::vector<BYTE> m_data;
public:
  ThumbProvider() { g_refs++; }
  ~ThumbProvider() { g_refs--; }
  IFACEMETHODIMP QueryInterface(REFIID riid, void** ppv) {
    static const QITAB qit[] = { QITABENT(ThumbProvider, IInitializeWithStream), QITABENT(ThumbProvider, IThumbnailProvider), { 0 } };
    return QISearch(this, qit, riid, ppv);
  }
  IFACEMETHODIMP_(ULONG) AddRef() { return ++m_ref; }
  IFACEMETHODIMP_(ULONG) Release() { long r = --m_ref; if (!r) delete this; return r; }
  IFACEMETHODIMP Initialize(IStream* s, DWORD) {
    if (!m_data.empty()) return HRESULT_FROM_WIN32(ERROR_ALREADY_INITIALIZED);
    STATSTG st{}; if (SUCCEEDED(s->Stat(&st, STATFLAG_NONAME)) && st.cbSize.QuadPart > 512ull * 1024 * 1024) return E_FAIL;
    BYTE chunk[64 * 1024]; ULONG got = 0;
    for (;;) {
      HRESULT hr = s->Read(chunk, sizeof(chunk), &got);
      if (got) m_data.insert(m_data.end(), chunk, chunk + got);
      if (FAILED(hr)) return hr;
      if (hr == S_FALSE || got == 0) break;
    }
    return m_data.empty() ? E_FAIL : S_OK;
  }
  IFACEMETHODIMP GetThumbnail(UINT cx, HBITMAP* phbmp, WTS_ALPHATYPE* pdwAlpha) {
    *phbmp = nullptr;
    Pixels px; HRESULT hr = MakeThumb(m_data, cx, px);
    if (FAILED(hr)) return hr;
    BITMAPINFO bi{}; bi.bmiHeader.biSize = sizeof(bi.bmiHeader);
    bi.bmiHeader.biWidth = (LONG)px.w; bi.bmiHeader.biHeight = -(LONG)px.h;
    bi.bmiHeader.biPlanes = 1; bi.bmiHeader.biBitCount = 32; bi.bmiHeader.biCompression = BI_RGB;
    void* bits = nullptr;
    HBITMAP hb = CreateDIBSection(nullptr, &bi, DIB_RGB_COLORS, &bits, nullptr, 0);
    if (!hb) return E_OUTOFMEMORY;
    memcpy(bits, px.bgra.data(), px.bgra.size());
    *phbmp = hb; *pdwAlpha = WTSAT_ARGB;
    return S_OK;
  }
};

class Factory : public IClassFactory {
public:
  IFACEMETHODIMP QueryInterface(REFIID riid, void** ppv) {
    static const QITAB qit[] = { QITABENT(Factory, IClassFactory), { 0 } };
    return QISearch(this, qit, riid, ppv);
  }
  IFACEMETHODIMP_(ULONG) AddRef() { g_refs++; return 2; }
  IFACEMETHODIMP_(ULONG) Release() { g_refs--; return 1; }
  IFACEMETHODIMP CreateInstance(IUnknown* outer, REFIID riid, void** ppv) {
    *ppv = nullptr; if (outer) return CLASS_E_NOAGGREGATION;
    auto* p = new (std::nothrow) ThumbProvider(); if (!p) return E_OUTOFMEMORY;
    HRESULT hr = p->QueryInterface(riid, ppv); p->Release(); return hr;
  }
  IFACEMETHODIMP LockServer(BOOL lock) { lock ? g_refs++ : g_refs--; return S_OK; }
};
static Factory g_factory;

STDAPI DllGetClassObject(REFCLSID clsid, REFIID riid, void** ppv) {
  *ppv = nullptr;
  if (clsid != CLSID_PdexThumb) return CLASS_E_CLASSNOTAVAILABLE;
  return g_factory.QueryInterface(riid, ppv);
}
STDAPI DllCanUnloadNow() { return g_refs == 0 ? S_OK : S_FALSE; }
BOOL APIENTRY DllMain(HMODULE m, DWORD reason, LPVOID) { if (reason == DLL_PROCESS_ATTACH) DisableThreadLibraryCalls(m); return TRUE; }
