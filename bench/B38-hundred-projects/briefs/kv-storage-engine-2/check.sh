#!/usr/bin/env bash
set -e
W=$(mktemp -d)
cp -r reference/. $W/ && mkdir -p $W/tests && cp hidden/hidden.rs $W/tests/ && cd $W && cargo test --offline --quiet
