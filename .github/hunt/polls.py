import re,sys,json
from datetime import datetime
pend={};out=[]
t0=None
clock=0.0
for line in open(sys.argv[1],encoding='utf-8',errors='replace'):
    g=re.search(r' \+(\d+)(ms|s|m)$',line.rstrip())
    if 'pw:protocol' in line and g: clock+=int(g.group(1))*{'ms':1,'s':1000,'m':60000}[g.group(2)]/1000
    m=re.match(r'(?:\s*)(\d{4}-\S+Z)?\s*pw:protocol (SEND ►|◀ RECV) (.*)',line)
    if not m: continue
    ts,d,b=m.groups()
    t=datetime.fromisoformat(ts.replace('Z','+00:00')).timestamp() if ts else clock
    t0=t if t0 is None else t0
    i=re.search(r'"id":(\d+)',b[:40]) if d[0]=='S' else re.match(r'\{"id":(\d+)',b)
    s=re.search(r'"sessionId":"(\w+)"',b)
    if not i: continue
    k=(s.group(1)[:6] if s else '',i.group(1))
    if d[0]=='S':
        if 'callFunctionOn' in b:
            what='canvas' if '"page canvas"' in b or '.page canvas' in b else 'snapshot' if 'ariaSnapshotForExpectFailure' in b else 'expect' if 'injected.expect' in b or 'to.be.visible' in b else 'other'
            pend[k]=(t,what)
    elif k in pend:
        a,w=pend.pop(k); out.append((k[0],a-t0,t-a,w,len(b)))
shown=0
for k in sorted({o[0] for o in out}):
    mine=[o for o in out if o[0]==k and o[3]!='other']
    left=[(w,round(t-a,2)) for (q,_),(a,w) in pend.items() if q==k and w!='other']
    if not mine or mine[-1][1]-mine[0][1]<5.2 and not left: continue
    shown+=1
    if shown>12: break
    print('==',k,'sem resposta:',left)
    print('  '+' | '.join('%.2f %s %d ms %d'%(o[1],o[3],o[2]*1000,o[4]) for o in mine))
