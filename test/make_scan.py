from PIL import Image, ImageDraw, ImageFont, ImageFilter
import os, random
font = os.path.expanduser('~/.fonts/NanumGothic.ttf')
pages = []
texts = [
  ['2단원. 아시아의 인구', '아시아에는 세계 인구의 절반 이상이 산다.', '인구는 하천 유역과 해안 평야에 밀집한다.', '건조 기후 지역은 인구가 희박하다.', 'Population density map of Asia, 2025'],
  ['3단원. 도시의 성장', '도시화가 빠르게 진행되고 있다.', '메가시티는 인구 1000만 명 이상의 도시이다.', '서울, 도쿄, 자카르타, 마닐라', 'Megacities grow fast in South Asia.'],
]
random.seed(1)
for lines in texts:
    W, H = 1654, 2339  # A4 @ 200dpi
    im = Image.new('L', (W, H), 245)
    d = ImageDraw.Draw(im)
    big = ImageFont.truetype(font, 64); f = ImageFont.truetype(font, 44)
    d.text((160, 200), lines[0], font=big, fill=20)
    for i, ln in enumerate(lines[1:]):
        d.text((160, 380 + i * 90), ln, font=f, fill=30)
    im = im.rotate(0.4, fillcolor=245, resample=Image.BICUBIC).filter(ImageFilter.GaussianBlur(0.6))
    pages.append(im.convert('RGB'))
pages[0].save('fixtures/scanned.pdf', save_all=True, append_images=pages[1:], resolution=200)
print('ok')
