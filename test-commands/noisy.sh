#!/bin/bash
echo "Generating lots of output..."
for i in {1..100}; do
    echo "Line $i: $(head -c 50 /dev/urandom | base64)"
    sleep 0.05
done
echo "Done!"
