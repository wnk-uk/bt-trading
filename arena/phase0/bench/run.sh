#!/bin/sh
# usage: sh arena/phase0/bench/run.sh <model> <requests> <concurrency>
m=$1; tag=$(echo "$m" | tr ':/' '__')_c$3
log=arena/phase0/logs/vram_$tag.log; : > "$log"
(while true; do nvidia-smi --query-gpu=memory.used,utilization.gpu --format=csv,noheader,nounits >> "$log"; sleep 1; done) & SMI=$!
node arena/phase0/bench/bench.mts "$m" "$2" "$3" 2>&1 | grep -v -e ExperimentalWarning -e "--trace-warnings"
kill $SMI
echo "peak VRAM MiB, GPU%: $(sort -t, -k1 -n "$log" | tail -1)"
