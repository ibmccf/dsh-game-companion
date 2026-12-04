import sys, time, json, os
t0 = time.time()
from rapidocr import RapidOCR
engine = RapidOCR()
t1 = time.time()
print(f"engine load: {(t1-t0)*1000:.0f} ms")
for path in sys.argv[1:]:
    if not os.path.exists(path):
        print("missing:", path); continue
    t2 = time.time()
    result = engine(path)
    ms = (time.time()-t2)*1000
    txts = getattr(result, 'txts', None) or []
    scores = getattr(result, 'scores', None) or []
    boxes = getattr(result, 'boxes', None)
    h = None
    try:
        import cv2
        img = cv2.imread(path)
        h = img.shape[0]
    except Exception:
        pass
    print(f"--- {os.path.basename(path)}  {ms:.0f} ms  lines={len(txts)}")
    for i, text in enumerate(txts):
        y = None
        if boxes is not None and i < len(boxes):
            try:
                ys = [p[1] for p in boxes[i]]
                y = (min(ys)+max(ys))/2
                if h: y = round(y/h, 3)
            except Exception:
                pass
        score = scores[i] if i < len(scores) else None
        print(f"  y={y} score={score} | {text}")
