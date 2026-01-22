#!/bin/bash
echo "Interactive mode. Commands: status, quit"
while read -p "> " cmd; do
    case "$cmd" in
        status) echo "All systems operational" ;;
        quit) echo "Goodbye!"; exit 0 ;;
        *) echo "Unknown command: $cmd" ;;
    esac
done
