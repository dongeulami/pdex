# A PDF that already carries annotations written by another program
from pypdf import PdfReader, PdfWriter
from pypdf.generic import (DictionaryObject, NameObject, ArrayObject, FloatObject, NumberObject,
                           TextStringObject, BooleanObject)
r = PdfReader('fixtures/korean.pdf'); w = PdfWriter(); w.append(r)
page = w.pages[0]
H = 841.89
def arr(*v): return ArrayObject([FloatObject(x) for x in v])
hl = DictionaryObject({
  NameObject('/Type'): NameObject('/Annot'), NameObject('/Subtype'): NameObject('/Highlight'),
  NameObject('/Rect'): arr(58, H-146, 340, H-128), NameObject('/C'): arr(0.5, 1, 0.5),
  # deliberately "Preview-like" quad order (LL LR UL UR) to test normalisation
  NameObject('/QuadPoints'): arr(58, H-146, 340, H-146, 58, H-128, 340, H-128),
  NameObject('/T'): TextStringObject('Preview'), NameObject('/Contents'): TextStringObject('미리보기에서 단 형광펜'),
})
ft = DictionaryObject({
  NameObject('/Type'): NameObject('/Annot'), NameObject('/Subtype'): NameObject('/FreeText'),
  NameObject('/Rect'): arr(300, 450, 520, 480), NameObject('/DA'): TextStringObject('/Helvetica 14 Tf 0.9 0.1 0.1 rg'),
  NameObject('/Contents'): TextStringObject('Old text box (no AP)'),
})
note = DictionaryObject({
  NameObject('/Type'): NameObject('/Annot'), NameObject('/Subtype'): NameObject('/Text'),
  NameObject('/Rect'): arr(500, 700, 520, 720), NameObject('/Contents'): TextStringObject('기존 메모입니다'),
  NameObject('/C'): arr(1, 0.8, 0), NameObject('/Open'): BooleanObject(False),
})
link = DictionaryObject({
  NameObject('/Type'): NameObject('/Annot'), NameObject('/Subtype'): NameObject('/Link'),
  NameObject('/Rect'): arr(60, 100, 300, 120),
  NameObject('/A'): DictionaryObject({NameObject('/S'): NameObject('/URI'), NameObject('/URI'): TextStringObject('https://example.com')}),
})
for d in (hl, ft, note, link):
    w.add_annotation(page_number=0, annotation=d)
w.write('fixtures/annotated.pdf')
print('ok')
