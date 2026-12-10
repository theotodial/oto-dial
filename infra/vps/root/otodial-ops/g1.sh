cd /var/www/oto-dial; git remote -v | head -2; git ls-remote origin refs/heads/tenant-isolation 2>&1 | head -3
GIT_TERMINAL_PROMPT=0 timeout 60 git push origin d4c2322bd06717b14c79db6689f97e857fe371fe:refs/heads/tenant-isolation 2>&1 | tail -3
git ls-remote origin refs/heads/tenant-isolation 2>&1 | head -2
