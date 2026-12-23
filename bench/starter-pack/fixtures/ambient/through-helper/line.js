"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.same = same;
exports.trimmed = trimmed;
const base_js_1 = __importDefault(require("./base.js"));
const differ = new base_js_1.default();
function same(a, b, options) {
    return differ.diff(a, b, options);
}
function trimmed(a, b) {
    return a.trim() === b.trim();
}
