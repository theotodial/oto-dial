import sys, json, urllib.request, re
env = open('/var/www/oto-dial/backend/.env').read()
key = re.search(r'^TELNYX_API_KEY=(.*)$', env, re.M).group(1).strip().strip('"').strip("'")
def tx(method, path, body=None):
    req = urllib.request.Request('https://api.telnyx.com'+path, method=method, data=json.dumps(body).encode() if body is not None else None,
        headers={'Authorization':'Bearer '+key,'Content-Type':'application/json','Accept':'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=20) as r: return r.status, json.loads(r.read() or b'{}')
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b'{}')
if __name__ == '__main__':
    m, p = sys.argv[1], sys.argv[2]; b = json.loads(sys.argv[3]) if len(sys.argv) > 3 else None
    s, d = tx(m, p, b); print(s); print(json.dumps(d, indent=1)[:int(sys.argv[4]) if len(sys.argv)>4 else 6000])
