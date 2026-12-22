export LC_ALL=C
exec 2>/dev/null
test -r /proc/stat && test -r /proc/meminfo || exit 1
echo @sample
awk '/^cpu /{for(i=2;i<=9;i++) sum+=$i;printf "%.0f %.0f ",sum,$5+$6}' /proc/stat
awk '{print $1}' /proc/uptime
awk -F'[: ]+' 'NR>2 && $2!="lo" && $1!="lo"{k=($1==""?3:2);rx+=$k;tx+=$(k+8)}END{printf "%.0f %.0f\n",rx,tx}' /proc/net/dev || echo -
awk '$3 ~ /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme[0-9]+n[0-9]+|mmcblk[0-9]+)$/ {r+=$6;w+=$10;n++}END{if(n)printf "%.0f %.0f\n",512*r,512*w;else print "-"}' /proc/diskstats || echo -
awk '/^MemTotal:/{m=$2}/^MemAvailable:/{a=$2}/^SwapTotal:/{s=$2}/^SwapFree:/{f=$2}END{print int(m/1024),int((m-a)/1024),int(a/1024),int(s/1024),int((s-f)/1024)}' /proc/meminfo
cat /proc/loadavg
uptime -p || echo -
echo @proc
ps -eo pid=,user=,pcpu=,pmem=,comm= --sort=-pcpu | head -n 15
if [ "$full" = 1 ]; then
 echo @base
 uname -srm
 awk -F': ' '/model name/{print $2;found=1;exit} END{if(!found)print "-"}' /proc/cpuinfo
 grep -c '^cpu[0-9]' /proc/stat
 who | awk '{print $1}' | sort -u | paste -sd, -
 echo @disk
 df -hlP | tail -n +2
 echo @docker
 timeout 4 docker ps -a --format '{{.Names}}|{{.Image}}|{{.Status}}' | head -100
 echo @usage
 timeout 5 docker stats --no-stream --format '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}' | head -100
fi
