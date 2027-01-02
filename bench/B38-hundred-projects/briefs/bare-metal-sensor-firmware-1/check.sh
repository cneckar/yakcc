#!/usr/bin/env bash
set -e
W=$(mktemp -d)
cp -r reference/src $W/src && mkdir -p $W/hidden && cp hidden/test.c $W/hidden/ && cd $W && gcc -std=c11 -Wall -Isrc src/*.c hidden/test.c -o t -lm && ./t
