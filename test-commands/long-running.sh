#!/bin/bash
echo "Long running process started at $(date)"
i=1
while true; do
    echo "[$(date +%H:%M:%S)] Tick $i"
    sleep 2
    ((i++))
done
