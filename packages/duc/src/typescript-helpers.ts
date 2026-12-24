// SPDX-License-Identifier: Apache-2.0
/**
 * TypeScript's CommonJS module helpers that R knows (DEC-EMIT-EXPORTS-AS-BINDINGS-001, the steward's
 * ruling of 15:40 UTC 12-23 on #1667). Each is a statement exactly as TypeScript emits it, with the
 * packages of the starter pack it was found in and the TypeScript each declares. A module's part is
 * one of them when its graph, or the graph its own text lifts to, has the graph identity of the
 * statement here, never by its name.
 */
export interface TypeScriptHelper {
  readonly name: string;
  /** The packages it was found in, with the TypeScript version each declares. */
  readonly foundIn: string;
  readonly text: string;
}

export const TYPESCRIPT_HELPERS: readonly TypeScriptHelper[] = [
  {
    name: "__importDefault",
    foundIn: "diff@9.0.0 (typescript ^6.0.2), react-native-uuid@3.0.0 (typescript ~5.9)",
    text: 'var __importDefault = (this && this.__importDefault) || function (mod) {\n    return (mod && mod.__esModule) ? mod : { "default": mod };\n};',
  },
  {
    name: "__importStar",
    foundIn: "ip-address@10.7.7 (typescript <5.6.0), magic-bytes.js@1.14.2 (typescript ^4.3.5)",
    text: 'var __importStar = (this && this.__importStar) || function (mod) {\n    if (mod && mod.__esModule) return mod;\n    var result = {};\n    if (mod != null) for (var k in mod) if (k !== "default" && Object.prototype.hasOwnProperty.call(mod, k)) __createBinding(result, mod, k);\n    __setModuleDefault(result, mod);\n    return result;\n};',
  },
  {
    name: "__importStar",
    foundIn:
      "@fast-csv/format@6.2.3 (no TypeScript declared), @fast-csv/parse@6.2.3 (no TypeScript declared)",
    text: 'var __importStar = (this && this.__importStar) || (function () {\n    var ownKeys = function(o) {\n        ownKeys = Object.getOwnPropertyNames || function (o) {\n            var ar = [];\n            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;\n            return ar;\n        };\n        return ownKeys(o);\n    };\n    return function (mod) {\n        if (mod && mod.__esModule) return mod;\n        var result = {};\n        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);\n        __setModuleDefault(result, mod);\n        return result;\n    };\n})();',
  },
  {
    name: "__createBinding",
    foundIn: "magic-bytes.js@1.14.2 (typescript ^4.3.5)",
    text: "var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {\n    if (k2 === undefined) k2 = k;\n    Object.defineProperty(o, k2, { enumerable: true, get: function() { return m[k]; } });\n}) : (function(o, m, k, k2) {\n    if (k2 === undefined) k2 = k;\n    o[k2] = m[k];\n}));",
  },
  {
    name: "__createBinding",
    foundIn:
      "@fast-csv/format@6.2.3 (no TypeScript declared), @fast-csv/parse@6.2.3 (no TypeScript declared), ip-address@10.7.7 (typescript <5.6.0), react-native-uuid@3.0.0 (typescript ~5.9)",
    text: 'var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {\n    if (k2 === undefined) k2 = k;\n    var desc = Object.getOwnPropertyDescriptor(m, k);\n    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {\n      desc = { enumerable: true, get: function() { return m[k]; } };\n    }\n    Object.defineProperty(o, k2, desc);\n}) : (function(o, m, k, k2) {\n    if (k2 === undefined) k2 = k;\n    o[k2] = m[k];\n}));',
  },
  {
    name: "__setModuleDefault",
    foundIn:
      "@fast-csv/format@6.2.3 (no TypeScript declared), @fast-csv/parse@6.2.3 (no TypeScript declared), ip-address@10.7.7 (typescript <5.6.0), magic-bytes.js@1.14.2 (typescript ^4.3.5)",
    text: 'var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {\n    Object.defineProperty(o, "default", { enumerable: true, value: v });\n}) : function(o, v) {\n    o["default"] = v;\n});',
  },
];
