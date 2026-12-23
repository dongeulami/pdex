"""pdex ghost mascot, drawn from scratch for pdex (coordinates in a 1024 x 1024 box)."""
import cairocffi as cairo, math, sys
BODY = """M 292 492
C 300 470 334 456 350 420
C 366 384 372 330 398 288
C 424 246 460 226 496 226
C 560 226 604 278 620 352
C 626 380 636 398 652 384
C 662 342 672 304 696 292
C 724 280 744 304 740 344
C 734 414 708 470 664 520
C 692 552 716 580 730 608
C 738 626 726 640 704 642
C 688 644 674 650 670 668
C 664 712 676 768 690 806
C 694 820 684 826 670 820
C 628 802 594 778 566 750
C 548 772 520 790 492 786
C 470 782 460 758 446 736
C 438 722 428 712 410 708
C 384 704 356 700 334 690
C 320 684 322 664 326 640
C 332 600 336 560 336 526
C 324 524 306 520 296 512
C 288 506 288 498 292 492 Z"""
FOLDS = [((346,492),(344,540),(342,584)), ((408,566),(412,630),(420,684)), ((480,620),(490,690),(506,756)), ((560,560),(588,644),(626,720))]
EYES = [(424,350,25,39,-0.12),(504,348,25,39,-0.12)]
def path(c, d):
    t = d.split(); i = 0
    while i < len(t):
        k = t[i]
        if k == 'M': c.move_to(float(t[i+1]), float(t[i+2])); i += 3
        elif k == 'C': c.curve_to(*map(float, t[i+1:i+7])); i += 7
        elif k == 'Z': c.close_path(); i += 1
def taper(c, p0, p1, p2, w):
    # quadratic-ish tapered stroke: polygon along curve with width w*sin(pi t)
    pts = []
    N = 30
    for j in range(N+1):
        s = j/N
        x = (1-s)**2*p0[0]+2*(1-s)*s*p1[0]+s*s*p2[0]; y = (1-s)**2*p0[1]+2*(1-s)*s*p1[1]+s*s*p2[1]
        dx = 2*(1-s)*(p1[0]-p0[0])+2*s*(p2[0]-p1[0]); dy = 2*(1-s)*(p1[1]-p0[1])+2*s*(p2[1]-p1[1])
        L = math.hypot(dx,dy) or 1; nx, ny = -dy/L, dx/L
        ww = w*(0.25+0.75*math.sin(math.pi*min(1,s*1.15)))*(1 if s<0.85 else (1-s)/0.15*0.8+0.2)
        pts.append((x,y,nx*ww/2,ny*ww/2))
    c.move_to(pts[0][0]+pts[0][2], pts[0][1]+pts[0][3])
    for x,y,a,b in pts: c.line_to(x+a,y+b)
    for x,y,a,b in reversed(pts): c.line_to(x-a,y-b)
    c.close_path(); c.fill()
def draw(c, mode='full', lw=20, ink=(0.12,0.14,0.07)):
    """mode: full | body (white fill only) | line (ink only)"""
    if mode in ('full','body'):
        path(c, BODY); c.set_source_rgb(1,1,1) if mode=='full' else c.set_source_rgba(0,0,0,1); c.fill()
    if mode in ('full','line'):
        c.set_source_rgb(*ink) if mode=='full' else c.set_source_rgba(0,0,0,1)
        path(c, BODY); c.set_line_width(lw); c.set_line_join(cairo.LINE_JOIN_ROUND); c.set_line_cap(cairo.LINE_CAP_ROUND); c.stroke()
        for f in FOLDS: taper(c, *f, w=lw*0.9)
        for x,y,rx,ry,a in EYES:
            c.save(); c.translate(x,y); c.rotate(a); c.scale(rx,ry); c.arc(0,0,1,0,2*math.pi); c.restore(); c.fill()
if __name__ == '__main__':
    S=600; s=cairo.ImageSurface(cairo.FORMAT_ARGB32,S,S); c=cairo.Context(s)
    c.set_source_rgb(0.886,0.933,0.514); c.paint(); c.scale(S/1024,S/1024); draw(c); s.write_to_png(sys.argv[1] if len(sys.argv)>1 else '/tmp/gh/p.png')
