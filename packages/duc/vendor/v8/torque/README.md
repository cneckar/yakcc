# V8's Torque and CSA built-ins, as V8's own compiler builds them

This is lane:core's part of `vendor/v8` (#1366, DEC-DUC-V8-BUILTIN-GRAPHS-001). The rest of `vendor/v8` is lane:c's.

## `graphs/`

Each file holds one built-in's TurboFan graph after the `V8.TFCSAEarlyOptimization` phase. That is the point where every CSA macro is inlined and allocation is still `AllocateRaw`, before V8 lowers memory. The graphs come from the V8 in Node v22.23.5 (12.4.254.21):

- source: `https://nodejs.org/dist/v22.23.5/node-v22.23.5.tar.gz`
- SHA-256: `5ae198a2ec0513ea8b7ef28f71094c9a7931a44e4db17b1734d76fe958e0ff36`
- built by Node's own build, with Node's features

`src/raise-turbofan.ts` writes these graphs as C++, and the C front end raises that to atoms.

### File format

`{ builtin, v8, phase, params, nodes }`.

- `params` is the parameter count, from `Start`'s value outputs.
- Each node has:
  - `id`, `op` and `label`;
  - `root`, the root's name, for a heap constant that is one of the isolate's roots;
  - `bits`, the exact value as hex, for a float constant, because its label rounds to six digits;
  - `in`, its inputs in input order, each `[node id, "v" | "e" | "c" | "f"]`: value, effect, control or frame state.

Heap addresses are removed from labels, so the files do not change from run to run.

## `mksnapshot-names.patch`

This patch changes how `--trace-turbo` prints graphs, so that every constant in a graph is named. It does not change any code V8 generates.

- **`src/codegen/external-reference.cc`:** an external reference prints its name from the isolate's `ExternalReferenceTable`, for example `<StackGuard::address_of_jslimit()>`. Unpatched, only runtime functions get a name.
- **`src/compiler/graph-visualizer.cc`:** a heap constant that is a root gets a `root` field, for example `no_elements_protector`, since several protector cells print alike. A float constant gets a `bits` field.

## Regenerating

This is a maintainer step. CI never runs it. It takes about 40 minutes on 4 cores, and the build needs about 10 GB.

```sh
tar xzf node-v22.23.5.tar.gz && cd node-v22.23.5
patch -p1 < <yakcc>/packages/duc/vendor/v8/torque/mksnapshot-names.patch
CC=clang CXX=clang++ python3 configure.py --ninja
ninja -C out/Release mksnapshot
cd <yakcc>/packages/duc
node scripts/v8-builtin-graphs.mjs <node>/out/Release/mksnapshot \
  ArrayPrototypeLastIndexOf ArrayIndexOf MathAbs MathFloor MathMax NumberIsInteger ArrayIncludes \
  ArrayPrototypeAt ArrayPrototypeSlice ArrayPrototypeJoin ArrayPrototypeReverse \
  ArrayPrototypeConcat StringPrototypeAt StringPrototypeCharAt StringPrototypeCharCodeAt \
  StringPrototypeCodePointAt StringPrototypeIndexOf StringPrototypeIncludes \
  StringPrototypeStartsWith StringPrototypeEndsWith StringPrototypeSlice StringPrototypeSubstring \
  StringPrototypeSubstr StringPrototypeRepeat StringPrototypePadStart StringPrototypePadEnd \
  StringPrototypeTrim StringPrototypeConcat MathMin MathRound MathCeil MathTrunc MathSign \
  MathFround MathClz32 MathImul MathHypot MathPow MathSqrt NumberIsSafeInteger NumberIsFinite \
  NumberIsNaN NumberParseInt NumberParseFloat LoadJoinElement_DictionaryElements_0 \
  LoadJoinElement_FastDoubleElements_0 LoadJoinElement_FastSmiOrObjectElements_0 \
  LoadJoinElement_GenericElementsAccessor_0 ArrayMap ArrayFilter ArrayForEach ArrayEvery \
  ArraySome ArrayPrototypeFind ArrayPrototypeFindIndex ArrayPrototypeFindLast ArrayReduce \
  ArrayReduceRight ArrayPrototypeSort MapPrototypeGet MapPrototypeSet MapPrototypeHas \
  MapPrototypeDelete SetPrototypeAdd SetPrototypeHas SetPrototypeDelete \
  CanUseSameAccessor_FastDoubleElements_0 CanUseSameAccessor_FastObjectElements_0 \
  CanUseSameAccessor_FastSmiElements_0 CanUseSameAccessor_GenericElementsAccessor_0 \
  Delete_FastDoubleElements_0 Delete_FastObjectElements_0 Delete_FastSmiElements_0 \
  Delete_GenericElementsAccessor_0 Load_FastDoubleElements_0 Load_FastObjectElements_0 \
  Load_FastSmiElements_0 Load_GenericElementsAccessor_0 SortCompareDefault SortCompareUserFn \
  Store_FastDoubleElements_0 Store_FastObjectElements_0 Store_FastSmiElements_0 \
  Store_GenericElementsAccessor_0 ArrayPrototypePush ArrayPrototypePop ArrayPrototypeShift \
  ArrayPrototypeUnshift ArrayPrototypeSplice ArrayPrototypeFlat ArrayPrototypeFlatMap ArrayFrom \
  ArrayOf ArrayIsArray ArrayPrototypeToReversed ArrayPrototypeToSorted ArrayPrototypeWith \
  ArrayPrototypeToSpliced ArrayPrototypeFindLastIndex ArrayPrototypeCopyWithin \
  ArrayPrototypeReverse StringPrototypeSplit StringPrototypeReplace StringPrototypeTrimStart \
  StringPrototypeTrimEnd StringFromCharCode StringPrototypeToLowerCaseIntl ObjectKeys \
  ObjectEntries ObjectValues ObjectAssign ObjectFromEntries ObjectIs NumberPrototypeToString \
  RegExpPrototypeExec RegExpPrototypeTest StringPrototypeMatch StringPrototypeSearch \
  RegExpPrototypeReplace StringPrototypeReplaceAll ArrayPrototypeValues ArrayPrototypeKeys \
  ArrayPrototypeEntries ArrayIteratorPrototypeNext MapPrototypeEntries MapIteratorPrototypeNext \
  SetPrototypeValues SetIteratorPrototypeNext StringPrototypeIterator StringIteratorPrototypeNext \
  ObjectAssign MathAcos MathAcosh MathAsin MathAsinh MathAtan MathAtanh MathAtan2 MathCbrt MathCos \
  MathCosh MathExp MathExpm1 MathLog MathLog1p MathLog10 MathLog2 MathSin MathSinh MathTan MathTanh \
  ObjectHasOwn ObjectGetPrototypeOf StringPrototypeValueOf StringPrototypeToString \
  BooleanPrototypeToString BooleanPrototypeValueOf NumberPrototypeValueOf \
  TypedArrayPrototypeAt TypedArrayPrototypeJoin TypedArrayPrototypeSlice TypedArrayPrototypeEvery \
  TypedArrayPrototypeSome TypedArrayPrototypeMap TypedArrayPrototypeFilter \
  TypedArrayPrototypeForEach TypedArrayPrototypeFind TypedArrayPrototypeFindIndex \
  TypedArrayPrototypeFindLast TypedArrayPrototypeFindLastIndex TypedArrayPrototypeReduce \
  TypedArrayPrototypeReduceRight TypedArrayPrototypeSet TypedArrayPrototypeSubArray \
  TypedArrayPrototypeToReversed TypedArrayPrototypeWith TypedArrayPrototypeToSorted \
  TypedArrayPrototypeSort LoadJoinTypedElement_BigInt64Elements_0 \
  LoadTypedElement_BigInt64Elements_0 StoreTypedElementJSAny_BigInt64Elements_0 \
  StoreTypedElementNumeric_BigInt64Elements_0 LoadJoinTypedElement_BigUint64Elements_0 \
  LoadTypedElement_BigUint64Elements_0 StoreTypedElementJSAny_BigUint64Elements_0 \
  StoreTypedElementNumeric_BigUint64Elements_0 LoadJoinTypedElement_Float16Elements_0 \
  LoadTypedElement_Float16Elements_0 StoreTypedElementJSAny_Float16Elements_0 \
  StoreTypedElementNumeric_Float16Elements_0 LoadJoinTypedElement_Float32Elements_0 \
  LoadTypedElement_Float32Elements_0 StoreTypedElementJSAny_Float32Elements_0 \
  StoreTypedElementNumeric_Float32Elements_0 LoadJoinTypedElement_Float64Elements_0 \
  LoadTypedElement_Float64Elements_0 StoreTypedElementJSAny_Float64Elements_0 \
  StoreTypedElementNumeric_Float64Elements_0 LoadJoinTypedElement_Int16Elements_0 \
  LoadTypedElement_Int16Elements_0 StoreTypedElementJSAny_Int16Elements_0 \
  StoreTypedElementNumeric_Int16Elements_0 LoadJoinTypedElement_Int32Elements_0 \
  LoadTypedElement_Int32Elements_0 StoreTypedElementJSAny_Int32Elements_0 \
  StoreTypedElementNumeric_Int32Elements_0 LoadJoinTypedElement_Int8Elements_0 \
  LoadTypedElement_Int8Elements_0 StoreTypedElementJSAny_Int8Elements_0 \
  StoreTypedElementNumeric_Int8Elements_0 LoadJoinTypedElement_Uint16Elements_0 \
  LoadTypedElement_Uint16Elements_0 StoreTypedElementJSAny_Uint16Elements_0 \
  StoreTypedElementNumeric_Uint16Elements_0 LoadJoinTypedElement_Uint32Elements_0 \
  LoadTypedElement_Uint32Elements_0 StoreTypedElementJSAny_Uint32Elements_0 \
  StoreTypedElementNumeric_Uint32Elements_0 LoadJoinTypedElement_Uint8ClampedElements_0 \
  LoadTypedElement_Uint8ClampedElements_0 StoreTypedElementJSAny_Uint8ClampedElements_0 \
  StoreTypedElementNumeric_Uint8ClampedElements_0 LoadJoinTypedElement_Uint8Elements_0 \
  LoadTypedElement_Uint8Elements_0 StoreTypedElementJSAny_Uint8Elements_0 \
  StoreTypedElementNumeric_Uint8Elements_0 \
  DataViewPrototypeGetInt8 DataViewPrototypeSetInt8 DataViewPrototypeGetUint8 \
  DataViewPrototypeSetUint8 DataViewPrototypeGetInt16 DataViewPrototypeSetInt16 \
  DataViewPrototypeGetUint16 DataViewPrototypeSetUint16 DataViewPrototypeGetInt32 \
  DataViewPrototypeSetInt32 DataViewPrototypeGetUint32 DataViewPrototypeSetUint32 \
  DataViewPrototypeGetFloat32 DataViewPrototypeSetFloat32 DataViewPrototypeGetFloat64 \
  DataViewPrototypeSetFloat64 ObjectCreate ObjectIsExtensible ObjectGetOwnPropertyNames \
  StringPrototypeAnchor StringPrototypeBig StringPrototypeBlink StringPrototypeBold \
  StringPrototypeFixed StringPrototypeFontcolor StringPrototypeFontsize StringPrototypeItalics \
  StringPrototypeLink StringPrototypeSmall StringPrototypeStrike StringPrototypeSub \
  StringPrototypeSup \
  DatePrototypeGetDate DatePrototypeGetDay DatePrototypeGetFullYear DatePrototypeGetHours \
  DatePrototypeGetMilliseconds DatePrototypeGetMinutes DatePrototypeGetMonth \
  DatePrototypeGetSeconds DatePrototypeGetTime DatePrototypeGetTimezoneOffset \
  DatePrototypeGetUTCDate DatePrototypeGetUTCDay DatePrototypeGetUTCFullYear \
  DatePrototypeGetUTCHours DatePrototypeGetUTCMilliseconds DatePrototypeGetUTCMinutes \
  DatePrototypeGetUTCMonth DatePrototypeGetUTCSeconds DatePrototypeValueOf AtomicsLoad \
  AtomicsStore AtomicsAdd AtomicsSub AtomicsAnd AtomicsOr AtomicsXor AtomicsExchange ReflectGet \
  ReflectHas ReflectGetPrototypeOf MapPrototypeForEach MapPrototypeKeys MapPrototypeValues \
  SetPrototypeEntries SetPrototypeForEach WeakMapGet WeakMapPrototypeHas WeakMapPrototypeSet \
  WeakMapPrototypeDelete WeakSetPrototypeAdd WeakSetPrototypeHas WeakSetPrototypeDelete \
  WeakRefDeref ObjectGroupBy MapGroupBy StringPrototypeMatchAll ArrayPrototypeToString \
  TypedArrayFrom TypedArrayOf AtomicsCompareExchange DataViewPrototypeGetBigInt64 \
  DataViewPrototypeGetBigUint64 DataViewPrototypeSetBigInt64 DataViewPrototypeSetBigUint64 \
  ObjectGetOwnPropertyDescriptor ObjectPreventExtensions ObjectSetPrototypeOf \
  ReflectDeleteProperty ReflectGetOwnPropertyDescriptor ReflectIsExtensible \
  ReflectPreventExtensions ReflectSetPrototypeOf PromiseConstructor PromisePrototypeThen \
  PromisePrototypeCatch PromisePrototypeFinally PromiseResolveTrampoline PromiseReject PromiseAll \
  PromiseAllSettled PromiseAny PromiseRace PromiseWithResolvers FastFunctionPrototypeBind \
  ProxyConstructor ProxyRevocable MapConstructor SetConstructor WeakMapConstructor \
  WeakSetConstructor ObjectPrototypeToString ObjectPrototypeValueOf ObjectPrototypeIsPrototypeOf \
  FunctionPrototypeHasInstance SymbolPrototypeToString SymbolPrototypeValueOf \
  SymbolPrototypeDescriptionGetter TypedArrayConstructor TypedArrayPrototypeLength \
  TypedArrayPrototypeByteLength TypedArrayPrototypeByteOffset TypedArrayPrototypeToStringTag \
  TypedArrayPrototypeKeys TypedArrayPrototypeValues TypedArrayPrototypeEntries \
  ArrayBufferPrototypeGetByteLength ArrayBufferPrototypeGetMaxByteLength \
  ArrayBufferPrototypeGetResizable ArrayBufferIsView DataViewPrototypeGetBuffer \
  DataViewPrototypeGetByteLength DataViewPrototypeGetByteOffset NumberConstructor StringConstructor \
  BooleanConstructor ObjectConstructor ArrayConstructor IteratorPrototypeMap IteratorPrototypeFilter \
  IteratorPrototypeTake IteratorPrototypeDrop IteratorPrototypeFlatMap IteratorPrototypeReduce \
  IteratorPrototypeToArray IteratorPrototypeForEach IteratorPrototypeSome IteratorPrototypeEvery \
  IteratorPrototypeFind IteratorFrom SetPrototypeUnion SetPrototypeIntersection \
  SetPrototypeDifference SetPrototypeSymmetricDifference SetPrototypeIsSubsetOf \
  SetPrototypeIsSupersetOf SetPrototypeIsDisjointFrom SetPrototypeGetSize MapPrototypeGetSize \
  StringPrototypeIsWellFormed StringPrototypeToWellFormed RegExpConstructor RegExpPrototypeCompile \
  RegExpPrototypeDotAllGetter RegExpPrototypeFlagsGetter RegExpPrototypeGlobalGetter \
  RegExpPrototypeHasIndicesGetter RegExpPrototypeIgnoreCaseGetter RegExpPrototypeMultilineGetter \
  RegExpPrototypeSourceGetter RegExpPrototypeStickyGetter RegExpPrototypeUnicodeGetter \
  RegExpPrototypeUnicodeSetsGetter RegExpPrototypeMatch RegExpPrototypeMatchAll \
  RegExpPrototypeSearch RegExpPrototypeSplit RegExpStringIteratorPrototypeNext GlobalIsFinite \
  GlobalIsNaN SymbolPrototypeToPrimitive DatePrototypeToPrimitive AggregateErrorConstructor \
  WeakRefConstructor IteratorConstructor IteratorPrototypeGetToStringTag \
  IteratorPrototypeGetConstructor ArrayBufferPrototypeGetDetached ObjectPrototypeToLocaleString \
  ArrayPrototypeToLocaleString BigIntAdd BigIntSubtract BigIntMultiply BigIntDivide BigIntModulus \
  BigIntBitwiseAnd BigIntBitwiseOr BigIntBitwiseXor BigIntShiftLeft BigIntShiftRight \
  BigIntUnaryMinus BigIntLessThan BigIntLessThanOrEqual BigIntGreaterThan BigIntGreaterThanOrEqual \
  StringLessThan StringLessThanOrEqual StringGreaterThan StringGreaterThanOrEqual StringToNumber
```

The named built-ins are the methods `src/raise-turbofan-node.test.ts` runs, and the built-ins they reach through built-in pointers, which a graph does not name: `join`'s element loaders, `sort`'s comparators and element accessors, and typed arrays' element accessors, for every element kind. The script runs `mksnapshot --trace-turbo`, which writes every TurboFan built-in's graph in 13 s. It then writes the named built-ins, and every built-in their graphs call, transitively. Built-ins with no TurboFan graph are listed rather than written: hand-written assembly such as `Call_ReceiverIsAny`, and C++ built-ins.
