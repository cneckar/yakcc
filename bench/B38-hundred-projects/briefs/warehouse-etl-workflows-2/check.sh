#!/usr/bin/env bash
set -e
W=$(mktemp -d)
cp -r reference/src $W/src && mkdir -p $W/hidden && cp hidden/test_*.py $W/hidden/ && cd $W && python3 -m unittest discover -s hidden -v
