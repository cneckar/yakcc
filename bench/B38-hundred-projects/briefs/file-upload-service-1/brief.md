# Core logic for a file upload and media service

Implement the logic below in TypeScript, in `src/index.ts`, exporting the eight functions named here. Use only the language's standard library. Everything is pure: no network, disk, database, clock or randomness. Functions must not modify their arguments. The code must run under Node 22's built-in TypeScript type stripping (so no `enum`, `namespace` or constructor parameter properties).

Where a `RangeError` is called for, throw an instance of `RangeError` (the message is free). "Integer" below means a safe integer. Byte ranges are `{ start, end }` with **both ends inclusive**, counted from 0.

## 1. `planChunks(totalSize: number, chunkSize: number): { index: number; start: number; end: number }[]`

Splits a file into consecutive chunks of `chunkSize` bytes, in order, with `index` starting at 0. The last chunk may be shorter. A `totalSize` of 0 gives `[]`. Throw `RangeError` if `totalSize` is not an integer ≥ 0 or `chunkSize` is not an integer ≥ 1.

- `planChunks(10, 4)` → `[{index:0,start:0,end:3},{index:1,start:4,end:7},{index:2,start:8,end:9}]`
- `planChunks(8, 4)` → `[{index:0,start:0,end:3},{index:1,start:4,end:7}]`

## 2. `parseContentRange(header: string): { start: number; end: number; total: number } | null`

Parses the header sent with an uploaded chunk. The only accepted form is `bytes <start>-<end>/<total>`: lowercase `bytes`, exactly one space, then three runs of decimal digits (leading zeros allowed) separated by `-` and `/`, with nothing before or after. All three numbers must be safe integers and `start <= end < total`. Anything else, including `*` in any position, returns `null`. It never throws.

- `parseContentRange("bytes 0-499/1234")` → `{start:0,end:499,total:1234}`
- `parseContentRange("bytes 0-10/10")` → `null`

## 3. `addRange(received: Range[], chunk: Range, total: number): { received: Range[]; missing: Range[]; nextOffset: number; complete: boolean }`

`Range` is `{ start: number; end: number }`. Records a chunk of a resumable upload of `total` bytes. `received` holds the ranges stored so far; they are valid for `total` but may be in any order and may overlap.

- The returned `received` covers the old ranges plus `chunk`, sorted by `start`, with overlapping **and adjacent** ranges merged (0–4 and 5–7 become 0–7). Duplicate chunks are therefore harmless.
- `missing` lists the gaps in `0 … total-1`, sorted.
- `nextOffset` is the first byte not yet received (where the client should resume), or `total` if none is missing.
- `complete` is true when nothing is missing.

Throw `RangeError` unless `total` is an integer ≥ 1 and `chunk` has integer ends with `0 <= start <= end < total`.

- `addRange([], {start:5,end:9}, 20)` → `{received:[{start:5,end:9}], missing:[{start:0,end:4},{start:10,end:19}], nextOffset:0, complete:false}`
- `addRange([{start:0,end:4}], {start:5,end:9}, 10)` → `{received:[{start:0,end:9}], missing:[], nextOffset:10, complete:true}`

## 4. `detectFileType(bytes: Uint8Array): string | null`

Identifies a file from its leading bytes. "Text" signatures are the ASCII codes of the characters.

| Result | Required bytes |
|---|---|
| `"image/jpeg"` | starts with `FF D8 FF` (hex) |
| `"image/png"` | starts with `89 50 4E 47 0D 0A 1A 0A` (hex) |
| `"image/gif"` | starts with text `GIF87a` or `GIF89a` |
| `"image/webp"` | text `RIFF` at offset 0 and text `WEBP` at offset 8 (offsets 4–7 may be anything) |
| `"application/pdf"` | starts with text `%PDF-` |

Anything else, including input too short to hold a whole signature, returns `null`.

- `detectFileType(new Uint8Array([0xFF,0xD8,0xFF,0xE0]))` → `"image/jpeg"`
- `detectFileType(new Uint8Array([0x89,0x50,0x4E,0x47]))` → `null`

## 5. `sanitizeFilename(name: string): string`

Makes a client-supplied name safe. Apply these steps in this order:

1. Keep only what follows the last `/` or `\` (the whole name if there is neither).
2. Delete control characters (U+0000–U+001F and U+007F).
3. Replace each of `< > : " | ? *` with `_`.
4. Remove all leading and trailing spaces (U+0020) and dots, in any mixture.
5. If nothing is left, return `"file"`.
6. If longer than 100 characters, shorten to exactly 100. If there is an extension (from the last `.` to the end) that is at most 10 characters long including the dot, keep it and cut the part before it; otherwise keep the first 100 characters. No further trimming happens after this.

Inputs contain no characters outside the Basic Multilingual Plane.

- `sanitizeFilename("C:\\tmp/dir\\my:photo?.jpg")` (TypeScript string literal) → `"my_photo_.jpg"`
- `sanitizeFilename("uploads/ .. ")` → `"file"`

## 6. `fitThumbnail(source: Size, box: Size, mode: "contain" | "cover"): { width: number; height: number; crop: { x: number; y: number; width: number; height: number } }`

`Size` is `{ width: number; height: number }`. `crop` is the region of the source to use; `width` and `height` are the thumbnail's output size. Thumbnails are never enlarged. Throw `RangeError` unless all four input dimensions are integers ≥ 1. "Rounded" means the exact value rounded to the nearest integer, halves up, and then raised to 1 if it is 0.

**contain** (the whole image fits inside the box): `crop` is the whole source. If the source already fits (width and height both no larger than the box's), the output is the source size. Otherwise scale by the single factor that makes the image as large as possible within the box: the limiting side equals the box side exactly and the other is rounded.

**cover** (the thumbnail fills the box, excess cut off): the crop is the largest region of the source with the box's aspect ratio. One of its sides equals the source's side and the other is rounded. It is centred; if the leftover margin is odd, `x` or `y` is rounded down. The output is the box size, unless the crop is narrower or shorter than the box, in which case the output is the crop's size.

- `fitThumbnail({width:800,height:600}, {width:200,height:200}, "contain")` → `{width:200,height:150,crop:{x:0,y:0,width:800,height:600}}`
- `fitThumbnail({width:801,height:600}, {width:200,height:200}, "cover")` → `{width:200,height:200,crop:{x:100,y:0,width:600,height:600}}`
- `fitThumbnail({width:300,height:100}, {width:200,height:200}, "cover")` → `{width:100,height:100,crop:{x:100,y:0,width:100,height:100}}`

## 7. `createSignedLink(file: { fileId: string; expiresAt: number; filename?: string }, sign: (message: string) => string): string`

Builds a download link. `sign` is supplied by the caller and returns the signature of a string. The link is

`/files/<fileId>?expires=<expiresAt>&name=<filename>&sig=<signature>`

The `&name=…` part is present only when `filename` is not `undefined` (an empty string gives `&name=`). The message passed to `sign` is the link exactly as it appears up to, but not including, `&sig=`. `fileId`, `filename` and the signature are percent-encoded: every character except `A–Z a–z 0–9 - _ . ! ~ * ' ( )` becomes `%XX` (uppercase hex) for each of its UTF-8 bytes. Throw `RangeError` if `fileId` is empty or `expiresAt` is not an integer ≥ 0.

In these examples `sign` is `(m) => "k/" + m.length`:

- `createSignedLink({fileId:"abc",expiresAt:1000}, sign)` → `"/files/abc?expires=1000&sig=k%2F23"`
- `createSignedLink({fileId:"a b",expiresAt:5,filename:"x&y.png"}, sign)` → `"/files/a%20b?expires=5&name=x%26y.png&sig=k%2F37"`

## 8. `verifySignedLink(link: string, now: number, sign: (message: string) => string)`

Returns `{ ok: true; fileId: string; filename: string | null }` or `{ ok: false; reason: "malformed" | "bad_signature" | "expired" }`. It does not throw for any `link` string. Checks happen in this order:

1. **malformed**: the link is not exactly `/files/<id>?expires=<digits>`, then optionally `&name=<value>`, then `&sig=<value>`, in that order with nothing else. `<id>` is non-empty and has no `/`, `?` or `&`; the name value has no `&` and may be empty; the signature value is non-empty and has no `&`. An invalid percent-encoding in the id, name or signature is also malformed.
2. **bad_signature**: the decoded signature differs from `sign` applied to the link text before `&sig=`, taken exactly as received.
3. **expired**: `now` is greater than or equal to the number after `expires=` (same time unit as `expiresAt`).

On success `fileId` and `filename` are percent-decoded; `filename` is `null` when there is no `name` part.

With the same `sign` as above:

- `verifySignedLink("/files/abc?expires=1000&sig=k%2F23", 999, sign)` → `{ok:true,fileId:"abc",filename:null}`
- `verifySignedLink("/files/abc?expires=1000&sig=k%2F23", 1000, sign)` → `{ok:false,reason:"expired"}`
