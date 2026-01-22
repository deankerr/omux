#!/bin/bash
echo "Starting task..."
sleep 3
echo "About to crash..."
kill -SEGV $$
