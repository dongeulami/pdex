from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4, letter
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
pdfmetrics.registerFont(UnicodeCIDFont('HYSMyeongJo-Medium'))
pdfmetrics.registerFont(UnicodeCIDFont('HYGothic-Medium'))

c = canvas.Canvas('fixtures/korean.pdf', pagesize=A4)
W, H = A4
for n in range(1, 4):
    c.setFont('HYGothic-Medium', 22); c.drawString(60, H-90, f'{n}장. 아시아의 인구와 도시')
    c.setFont('HYSMyeongJo-Medium', 12)
    lines = ['아시아는 세계 인구의 약 60퍼센트가 살고 있는 대륙이다.',
             '인구 분포는 기후와 지형의 영향을 크게 받는다.',
             '하천 유역과 해안 평야에는 인구가 밀집해 있다.',
             '반면 건조 기후 지역과 고산 지대는 인구가 희박하다.',
             'The Ganges plain is one of the most densely populated regions.',
             '도시화가 빠르게 진행되면서 메가시티가 성장하고 있다.']
    for i, ln in enumerate(lines):
        c.drawString(60, H-140-i*24, ln)
    c.setStrokeColorRGB(0.2,0.4,0.8); c.rect(60, 200, W-120, 220)
    c.drawString(80, 390, '[탐구 활동] 지도를 보고 인구 밀집 지역을 찾아보자.')
    c.showPage()
c.save()

c = canvas.Canvas('fixtures/english.pdf', pagesize=letter)
W, H = letter
for n in range(1, 4):
    c.setFont('Helvetica-Bold', 26); c.drawString(72, H-100, f'Appendix {chr(64+n)}')
    c.setFont('Helvetica', 12)
    for i in range(20):
        c.drawString(72, H-150-i*20, f'Line {i+1}: The quick brown fox jumps over the lazy dog. Page {n}.')
    c.showPage()
c.save()
print('ok')
