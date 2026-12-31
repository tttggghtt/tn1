import base64, io, json, math, random, re, sys, unicodedata
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET

def unique(pairs):
    assert len(dict(pairs))==len(pairs), "1: key lặp"
    return dict(pairs)

def text(x):
    return isinstance(x,str) and bool(x.strip())

def labels(a):
    m=[re.match(r"^\s*([A-Za-z]|\d+)([.):])\s+\S",s) for s in a]
    if len(a)<2 or not all(m) or len({x[2] for x in m})!=1: return False
    return any(all(x[1].upper()==(str(i+1) if digit else chr(65+i)) for i,x in enumerate(m))
               for digit in (True,False)) and m[0][2]!=":"

def stratify(rows,seed=42):
    # Chỉ dùng trước khi ghi đề mới hoặc biến thể. Chạy trên toàn bộ đề.
    rng=random.Random(seed)
    groups=defaultdict(list)
    for q in rows:
        if q.get("kind")!="fill" and not q.get("lockOrder"):
            c=q["correct"]
            groups[len(q["answers"]),len(c) if isinstance(c,list) else 1].append(q)
    for (width,hits),qs in groups.items():
        pos=list(range(width)); rng.shuffle(pos); rng.shuffle(qs)
        for j,q in enumerate(qs):
            ids=q["correct"]; right=ids if isinstance(ids,list) else [ids]
            dst=sorted(pos[(j*hits+k)%width] for k in range(hits))
            a=q["answers"]; new=[None]*width
            good=[a[i] for i in right]; bad=[v for i,v in enumerate(a) if i not in right]
            rng.shuffle(good); rng.shuffle(bad)
            for i in range(width): new[i]=(good if i in dst else bad).pop()
            q.update(answers=new,correct=dst if isinstance(ids,list) else dst[0])

img_path_junk=re.compile(r"(?i)^(?:[a-z]:[\\/]|/mnt/|file:|[^:/\\]+\.(?:png|jpe?g|gif|webp|svg)$)")
placeholder_junk=re.compile(r"(?i)THAY_BANG|TOAN_BO_CHUOI|\bPLACEHOLDER\b|\[\s*(?:ảnh|hình)(?!\w)[^\]]*\](?!\()")
tags=set("svg g rect circle ellipse line polyline polygon path text tspan title desc".split())
attrs=set("xmlns viewBox width height x y x1 x2 y1 y2 dx dy r rx ry cx cy d points transform fill stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray opacity font-family font-size font-weight text-anchor dominant-baseline".split())
def image(v,where,embedded=False):
    assert text(v) and not img_path_junk.search(v), (4,where)
    if not embedded and v.startswith("https://"):
        assert urlsplit(v).hostname and not re.search(r"\s|\.{3}|…",v) and not placeholder_junk.search(v), (4,where)
        return
    m=re.fullmatch(r"data:image/(png|jpeg|webp|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})",v)
    assert m and len(m[2])%4==0, (4,where)
    raw=base64.b64decode(m[2],validate=True)
    if m[1]=="svg+xml":
        xml=raw.decode("utf-8-sig")
        assert not re.search(r"<!|<\?|\x00",xml), (4,where)
        root=ET.fromstring(xml)
        ns="{http://www.w3.org/2000/svg}"
        assert root.tag==ns+"svg", (4,where)
        for node in root.iter():
            assert node.tag.startswith(ns) and node.tag[len(ns):] in tags, (4,where)
            assert set(node.attrib)<=attrs and not any(re.search(r"(?i)url|[\\:/;@&]",s) for s in node.attrib.values()), (4,where)
            assert not placeholder_junk.search((node.text or "")+" "+(node.tail or "")), (4,where)
        return
    from PIL import Image
    if m[1]=="jpeg": assert b"\xff\xd9" in raw[-32:], (4,where)
    with Image.open(io.BytesIO(raw)) as im:
        assert im.format.lower()==m[1], (4,where)
        im.verify()
    with Image.open(io.BytesIO(raw)) as im: im.load()

def scope(value):
    m=re.fullmatch(r"(?:(\d+)-(\d+)/)?([1-9]\d*)",str(value))
    assert m, "8: dùng N hoặc đầu-cuối/N"
    n=int(m[3]); first=int(m[1] or 1); last=int(m[2] or n)
    assert 1<=first<=last<=n, (8,first,last,n)
    return first,last,n

def check(path,expected,mode,strip):
    assert mode in ("CONVERT","REWRITE_DISTRACTORS","GENERATE_NEW","VARIANT_CLONE") and type(strip) is bool
    lo,hi,n=scope(expected)
    data=json.loads(Path(path).read_text(encoding="utf-8"),object_pairs_hook=unique,
                    parse_constant=lambda x:sys.exit("1: "+x))
    json.dumps(data,ensure_ascii=False,allow_nan=False).encode("utf-8")
    assert isinstance(data,dict) and {"title","questions"}<=set(data)<={"title","questions","assets","subject","subjectTitle","credit"} and text(data["title"]),2
    assert "subject" not in data or isinstance(data["subject"],str) and re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}",data["subject"]),2
    assert "subjectTitle" not in data or text(data["subjectTitle"]) and len(data["subjectTitle"].encode("utf-16-le"))<=200 and not any(
        unicodedata.category(char) in {"Cc","Cf","Cs"} for char in data["subjectTitle"]),2
    assert "credit" not in data or text(data["credit"]) and len(data["credit"].encode("utf-16-le"))<=160 and not any(
        unicodedata.category(char) in {"Cc","Cf"} for char in data["credit"]),2
    rows=data["questions"]; assets=data.get("assets",{})
    assert isinstance(rows,list) and rows and isinstance(assets,dict),2
    for key,v in assets.items():
        assert re.fullmatch(r"[A-Za-z0-9_-]{1,64}",key), (4,key)
        image(v,key,True)
    req={"question","level","blocks","answers","reason"}
    hist=defaultdict(list)
    for i,q in enumerate(rows,lo):
        assert isinstance(q,dict) and req<=set(q)<=req|{"kind","group","correct","caseSensitive","numericTolerance","lockOrder","hint","source"},(2,i)
        fields=[q.get(k,"-") for k in ("question","reason","group","hint","source")]
        assert all(map(text,fields)) and type(q.get("lockOrder",False)) is bool,(2,i)
        a,k,c=q["answers"],q.get("kind","single"),q.get("correct")
        assert isinstance(a,list) and all(map(text,a)) and len(a)>=(1 if k=="fill" else 2),(2,i)
        assert type(q["level"]) is int and q["level"] in (1,2,3) and k in ("single","multiple","fill"),(3,i)
        if k=="fill":
            assert "correct" not in q and all(type(q.get(f,False)) is bool for f in ("caseSensitive","numericTolerance")),(3,i)
        else:
            assert not {"caseSensitive","numericTolerance"}.intersection(q),(3,i)
            ids=[c] if k=="single" else c
            assert isinstance(ids,list) and 1<=len(ids)<=len(a) and all(type(x) is int and 0<=x<len(a) for x in ids) and ids==sorted(set(ids)),(3,i)
            if not q.get("lockOrder"): hist[len(a),len(ids)].append(ids)
        assert isinstance(q["blocks"],list),(2,i)
        for b in q["blocks"]:
            assert isinstance(b,dict) and set(b) in ({"k","v"},{"k","v","lang"}),(2,i)
            t,v=b["k"],b["v"]
            assert t in ("img","code","text","table") and text(v) and ("lang" not in b or t=="code" and text(b["lang"])),(2,i)
            if t=="img":
                if v.startswith("@asset:"): assert v[7:] in assets,(4,i,v)
                else: image(v,i)
            else:
                fields.extend([v,b.get("lang","")])
                assert t!="code" or not re.search(r"(?m)^\s*(?:```|~~~)",v),(4,i)
        assert not any(placeholder_junk.search(v) for v in fields+a),(4,i)
        assert len({v.strip() for v in a})==len(a),(5,i)
        assert not strip or k=="fill" or not labels(a),(6,i)
    if mode in ("GENERATE_NEW","VARIANT_CLONE") and hi-lo+1==n:
        for (w,h),sets in hist.items():
            freq=Counter(x for ids in sets for x in ids)
            count=len(sets); p=h/w; mu=count*p
            limit=math.ceil(mu+max(2,1.65*math.sqrt(mu*(1-p))))
            assert max(freq.values())<=limit and (count<3*w or len(freq)==w),(7,w,h,limit,freq)
    assert len(rows)==hi-lo+1,(8,lo,hi,n,len(rows))
    print("8/8" if len(rows)==n else f"Lô {lo}-{hi} hợp lệ, ngoài lô {n-len(rows)}/{n} câu. Kiểm tra nhóm 7 sau khi ghép.",Counter(q["level"] for q in rows))

if __name__=="__main__":
    _,path,n,mode,flag=sys.argv
    if not __debug__ or flag not in ("true","false"): sys.exit("Bỏ -O và dùng true/false")
    check(path,n,mode,flag=="true")
