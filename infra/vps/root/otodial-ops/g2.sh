cd /var/www/oto-dial
echo "=== FS call rows since 13:50Z"; cp /root/otodial-ops/fsq.mjs backend/.fsq.mjs; (cd backend && node .fsq.mjs 2026-12-04T13:50:00Z 2>&1 | grep -v -E "MONGOOSE|trace-warn"); rm -f backend/.fsq.mjs
echo "=== CDR 14:00-14:10Z"; grep -a '"2026-12-04 14:0' /opt/freeswitch-lab/log/cdr-csv/Master.csv | cut -c1-330
echo "=== caps in dialplans/scripts"; grep -rn -E "sched_hangup|call_timeout|limit|ALLOTTED" /opt/freeswitch-lab/conf/dialplan/ /opt/freeswitch-lab/conf/scripts/otodial_*.lua 2>/dev/null | cut -c1-170
echo "=== Telnyx"
python3 - <<'PY'
import json,subprocess
def tx(path):
    o=subprocess.run(["python3","/root/otodial-ops/tx.py","GET",path],capture_output=True,text=True).stdout.split("\n",1)
    return json.loads(o[1]) if len(o)>1 and o[1].strip() else {}
ip=tx("/v2/ip_connections/3106732359278397321").get("data",{})
print("IPCONN", {"active":ip.get("active"),"in":{k:ip.get("inbound",{}).get(k) for k in ("channel_limit","timeout_2xx_secs")},"out":{k:ip.get("outbound",{}).get(k) for k in ("channel_limit","outbound_voice_profile_id","ani_override","ani_override_type")}})
cc=tx("/v2/credential_connections/2879954700558402724").get("data",{})
print("CREDCONN", {"in":{k:cc.get("inbound",{}).get(k) for k in ("channel_limit",)},"out":{k:cc.get("outbound",{}).get(k) for k in ("channel_limit","outbound_voice_profile_id")}})
for ov in ("3106731905823803239","2857454046992664455"):
    d=tx("/v2/outbound_voice_profiles/"+ov).get("data",{})
    print("OVP",ov,{k:d.get(k) for k in ("name","enabled","concurrent_call_limit","daily_spend_limit","daily_spend_limit_enabled","whitelisted_destinations","max_destination_rate","traffic_type","service_plan")})
nums=[]; page=1
while True:
    r=tx(f"/v2/phone_numbers?page[size]=250&page[number]={page}"); d=r.get("data",[]); nums+=d
    if len(d)<250: break
    page+=1
from collections import Counter
print("NUMBERS", len(nums), Counter(str(n.get("connection_id")) for n in nums))
json.dump([{"id":n["id"],"e164":n["phone_number"],"conn":n.get("connection_id"),"msg":n.get("messaging_profile_id"),"status":n.get("status")} for n in nums], open("/root/otodial-ops/numbers-snapshot.json","w"))
PY
echo "=== activity"; (cd backend && node --input-type=module -e '
import dotenv from "dotenv"; dotenv.config({path:"/var/www/oto-dial/backend/.env"}); import mongoose from "mongoose";
await mongoose.connect(process.env.MONGODB_URI); const db=mongoose.connection.db;
const since=new Date(Date.now()-24*3600e3);
const r=await db.collection("calls").aggregate([{$match:{createdAt:{$gte:since}}},{$group:{_id:{u:"$user",p:"$provider",d:"$direction"},n:{$sum:1}}}]).toArray();
console.log("calls24h", JSON.stringify(r.map(x=>[String(x._id.u).slice(-6),x._id.p||"telnyx",x._id.d,x.n])));
const pn=await db.collection("phonenumbers").aggregate([{$match:{status:"active"}},{$group:{_id:"$userId",n:{$sum:1}}}]).toArray(); console.log("active number owners", pn.length, "numbers", pn.reduce((a,b)=>a+b.n,0));
const live=await db.collection("calls").countDocuments({status:{$in:["initiated","dialing","ringing","in-progress","answered","active"]},createdAt:{$gte:new Date(Date.now()-3600e3)}}); console.log("possibly live calls (1h)", live);
await mongoose.disconnect();' 2>&1 | grep -v -E "MONGOOSE|trace-warn|\[mongo\]")
echo "token IPs last 3h: $(awk -v d="$(date -u -d '-3 hour' '+%d/%b/%Y:%H')" '$4 > "["d && /\/api\/webrtc\/token/ {print $1}' /var/log/nginx/otodial-access.log | sort -u | tr '\n' ' ')"
docker exec freeswitch-lab fs_cli -x "show channels count"
