// CI check: loads pdexthumb.dll, renders a PDF's thumbnail and writes it as a 32-bit BMP.
#define _CRT_SECURE_NO_WARNINGS
#include <windows.h>
#include <objbase.h>
#include <cstdio>
#include <vector>
typedef HRESULT (*RenderFn)(const BYTE*, UINT, UINT, UINT*, UINT*, BYTE*, UINT);
int main(int argc, char** argv) {
  if (argc < 4) { printf("usage: thumbtest dll pdf out.bmp [size]\n"); return 2; }
  UINT cx = argc > 4 ? atoi(argv[4]) : 256;
  CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);   // like Explorer: caller is an STA
  HMODULE m = LoadLibraryA(argv[1]); if (!m) { printf("LoadLibrary failed %lu\n", GetLastError()); return 1; }
  auto fn = (RenderFn)GetProcAddress(m, "PdexRenderThumb");
  auto gco = GetProcAddress(m, "DllGetClassObject");
  if (!fn || !gco) { printf("missing exports\n"); return 1; }
  FILE* f = fopen(argv[2], "rb"); if (!f) return 1;
  std::vector<BYTE> pdf; BYTE b[65536]; size_t n;
  while ((n = fread(b, 1, sizeof b, f)) > 0) pdf.insert(pdf.end(), b, b + n);
  fclose(f);
  std::vector<BYTE> px(cx * cx * 4); UINT w = 0, h = 0;
  HRESULT hr = fn(pdf.data(), (UINT)pdf.size(), cx, &w, &h, px.data(), (UINT)px.size());
  printf("hr=0x%08lx size=%ux%u\n", hr, w, h);
  if (FAILED(hr)) return 1;
  BITMAPFILEHEADER fh{}; BITMAPINFOHEADER ih{};
  ih.biSize = sizeof ih; ih.biWidth = w; ih.biHeight = -(LONG)h; ih.biPlanes = 1; ih.biBitCount = 32;
  fh.bfType = 0x4D42; fh.bfOffBits = sizeof fh + sizeof ih; fh.bfSize = fh.bfOffBits + w * h * 4;
  FILE* o = fopen(argv[3], "wb"); fwrite(&fh, sizeof fh, 1, o); fwrite(&ih, sizeof ih, 1, o); fwrite(px.data(), 1, w * h * 4, o); fclose(o);
  return 0;
}
