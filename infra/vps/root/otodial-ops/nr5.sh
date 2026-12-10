set -u
cd /var/www/oto-dial/backend
getenv(){ node -e 'const d=require("dotenv").parse(require("fs").readFileSync(".env"));process.stdout.write(d[process.argv[1]]||"")' "$1"; }
MU="$(getenv MONGODB_URI)"
echo "=== live-call precheck"
echo "FS channels: $(docker exec freeswitch-lab fs_cli -x 'show channels count' 2>&1 | tr '\n' ' ')"
mongosh "$MU" --quiet --eval 'printjson(db.calls.aggregate([{$match:{updatedAt:{$gt:new Date(Date.now()-30*60*1000)}}},{$group:{_id:"$status",n:{$sum:1}}}]).toArray())' 2>&1 | tail -8
echo "=== APPLY reconcile (forced, verified per-number)"
NR_APPLY=1 NR_FORCE=1 node /root/otodial-ops/nr_run.mjs 2>&1 | grep -aE "LOG|RESULT|Error" | cut -c1-300
echo "=== DB after"
mongosh "$MU" --quiet --eval 'printjson(db.phonenumbers.aggregate([{$group:{_id:{status:"$status",isActive:"$isActive"},n:{$sum:1}}}]).toArray()); printjson(db.phonenumbers.find({status:"active"},{phoneNumber:1,userId:1,isActive:1}).toArray()); printjson(db.phonenumbers.findOne({phoneNumber:"+14795984057"},{status:1,isActive:1,releasedAt:1,releasedReason:1,userId:1}))' 2>&1 | tail -40
echo "=== users with telnyxNumber still pointing at released numbers"
mongosh "$MU" --quiet --eval 'const rel=db.phonenumbers.distinct("phoneNumber",{status:"released"}); print(db.users.countDocuments({telnyxNumber:{$in:rel}}))' 2>&1 | tail -2
