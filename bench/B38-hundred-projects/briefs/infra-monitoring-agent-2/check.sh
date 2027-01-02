#!/usr/bin/env bash
set -e
W=$(mktemp -d)
cp -r reference/. $W/ && cp hidden/hidden_test.go $W/core/ && cd $W && GOFLAGS=-mod=mod GOPROXY=off go test ./core/
