#!/usr/bin/env bash
set -e
W=$(mktemp -d)
cp -r reference/src $W/src && mkdir -p $W/hidden && cp hidden/*.test.ts $W/hidden/ && cd $W && node --test 'hidden/**/*.test.ts'
