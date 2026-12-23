"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
class Diff {
    diff(a, b, options) {
        const until = Date.now() + ((options === null || options === void 0 ? void 0 : options.timeout) ?? Infinity);
        return Date.now() <= until ? a === b : undefined;
    }
}
exports.default = Diff;
