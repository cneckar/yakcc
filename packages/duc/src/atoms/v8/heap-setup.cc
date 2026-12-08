// SPDX-License-Identifier: Apache-2.0
// V8's heap setup and its read-only snapshot (#1563, DEC-DUC-V8-VALUES-001 stages 0 and A): the
// points where V8's own setup code is bound to yakcc's memory instead of V8's spaces, written as V8
// declares them, for the C++ front end to shave with V8's units (vendor/v8/src/heap, src/objects,
// src/snapshot and the rest). Each definition here takes the place of V8's definition of the same
// symbol: the shave takes a symbol from the first file that defines it, and this file is first.
//
// - Allocation: V8's slow paths (`MainAllocator::AllocateRawSlow`,
//   `HeapAllocator::AllocateRawLargeInternal`) take their object from `yk_v8_allocate`, which
//   bumps it in V8-shaped pages: 256 KiB, aligned, a `MemoryChunk` header first (its flags and its
//   metadata, whose `heap_` is the isolate's heap), so that V8's `MemoryChunk::FromAddress` and
//   `InReadOnlySpace` work on the objects. The fast paths, V8's, fail on an empty allocation area
//   and call these.
// - Read-only pages: V8's `ReadOnlySpace` allocates its objects itself, and takes each page from
//   `MemoryAllocator::AllocateReadOnlyPage`, here a 256 KiB aligned block with V8's
//   `ReadOnlyPageMetadata` at its start. The space keeps its pages, which the snapshot's serializer
//   walks and its deserializer fills. Pages have no permissions to set.
// - The write barrier's slow paths, the safepoint's, code-block zapping, the map-creation log,
//   sweeping and the mutexes: nothing. There is no concurrent marker or sweeper, no other thread
//   and no logger.
// - Code space and JIT pages: there are none. What V8 would call on them aborts. Nor is anything
//   thrown: `Isolate::Throw` aborts, which keeps V8's exception and stack-trace machinery out.
// - The isolate: `yk_v8_isolate` makes a zeroed one with what the setup reads set: the heap's
//   allocator, its main allocators' allocation areas, an open handle scope (the one
//   `Isolate::Init` opens around the setup), the string tables and counters `Isolate::Init`
//   makes. The read-only heap is V8's own `ReadOnlyHeap::SetUp`'s: empty, for
//   `Heap::CreateReadOnlyHeapObjects` to make, or, from `yk_v8_isolate_from`, deserialized from
//   the snapshot `yk_v8_ro_serialize` wrote. Members V8 keeps private are set at their offsets,
//   checked against the classes' sizes below.
#include <cstdlib>
#include <cstring>

#include "src/base/platform/memory-protection-key.h"
#include "src/base/platform/mutex.h"
#include "src/common/code-memory-access.h"
#include "src/execution/isolate.h"
#include "src/handles/handles.h"
#include "src/snapshot/read-only-serializer.h"
#include "src/snapshot/snapshot-data.h"
#include "src/heap/heap-allocator.h"
#include "src/heap/heap-write-barrier.h"
#include "src/heap/heap.h"
#include "src/heap/local-heap.h"
#include "src/heap/main-allocator.h"
#include "src/heap/memory-chunk-metadata.h"
#include "src/heap/memory-chunk.h"
#include "src/heap/read-only-heap.h"
#include "src/heap/read-only-spaces.h"
#include "src/heap/zapping.h"
#include "src/logging/log.h"
#include "src/objects/string-forwarding-table.h"
#include "src/objects/string-table.h"

// glibc's flag that libstdc++'s shared_ptr reads to skip its atomics (a BackingStore's count). The
// C library is musl, which has none: the setup runs on one thread, so 1.
extern "C" char __libc_single_threaded;
char __libc_single_threaded = 1;

// libstdc++'s `std::nothrow` (its new_handler.cc), which `std::weak_ptr::lock` passes: the C++
// library's sources are not shaved, its headers are, so it is defined here as libstdc++ does.
namespace std {
extern const nothrow_t nothrow;
const nothrow_t nothrow{};
}  // namespace std

namespace v8::internal {

// The private members' offsets (x64, Node v22's V8: no pointer compression, no sandbox), from
// clang's record layouts. A class whose size differs is a different V8: these are then wrong.
static_assert(sizeof(Isolate) == 66376);
static_assert(sizeof(Heap) == 3168);
static_assert(sizeof(HeapAllocator) == 1600);
static_assert(sizeof(MainAllocator) == 288);
static_assert(sizeof(MemoryChunk) == 16);
static_assert(sizeof(MemoryChunkMetadata) == 104);
constexpr size_t kHeapAllocatorInHeap = 32;      // Heap::heap_allocator_
constexpr size_t kLocalHeapInAllocator = 0;      // HeapAllocator::local_heap_
constexpr size_t kHeapInAllocator = 8;           // HeapAllocator::heap_
constexpr size_t kMainAllocators[] = {112, 408, 704, 1000, 1296};  // its optional<MainAllocator>s
constexpr size_t kAllocationInfo = 160;          // MainAllocator::allocation_info_
constexpr size_t kOwnedAllocationInfo = 168;     // MainAllocator::owned_allocation_info_
constexpr size_t kMetadataInChunk = 8;           // MemoryChunk::metadata_
constexpr size_t kHeapInMetadata = 24;           // MemoryChunkMetadata::heap_
constexpr size_t kStringTableInIsolate = 60184;            // Isolate::string_table_
constexpr size_t kStringForwardingTableInIsolate = 60192;  // Isolate::string_forwarding_table_
constexpr size_t kPage = size_t{1} << kPageSizeBits;
constexpr size_t kHandles = size_t{1} << 20;

static void yk_store(Address at, Address value) { memcpy(reinterpret_cast<void*>(at), &value, 8); }

// The metadata every page points at, and each kind's current page (0 regular, 1 read-only).
static Address yk_v8_metadata;
static Address yk_v8_page[2];
static Address yk_v8_top[2];

// A zeroed block of `size` bytes aligned to `align`.
static Address yk_v8_block(size_t size, size_t align) {
  void* p = aligned_alloc(align, size);
  if (p == nullptr) abort();
  memset(p, 0, size);
  return reinterpret_cast<Address>(p);
}

// A page: its header's flags and metadata.
static Address yk_v8_new_page(size_t size, bool read_only) {
  Address p = yk_v8_block(size, kPage);
  if (read_only) reinterpret_cast<MemoryChunk*>(p)->SetFlag(MemoryChunk::READ_ONLY_HEAP);
  yk_store(p + kMetadataInChunk, yk_v8_metadata);
  return p;
}

// An object of `size` bytes, its address (untagged): bumped in its kind's page, or a page of its
// own when it is larger than a page holds.
Address yk_v8_allocate(int size, bool read_only) {
  size_t n = (static_cast<size_t>(size) + 7) & ~size_t{7};
  size_t header = sizeof(MemoryChunk);
  if (n + header > kPage) {
    return yk_v8_new_page((n + header + kPage - 1) & ~(kPage - 1), read_only) + header;
  }
  int k = read_only ? 1 : 0;
  if (yk_v8_page[k] == 0 || yk_v8_top[k] + n > yk_v8_page[k] + kPage) {
    yk_v8_page[k] = yk_v8_new_page(kPage, read_only);
    yk_v8_top[k] = yk_v8_page[k] + header;
  }
  Address at = yk_v8_top[k];
  yk_v8_top[k] += n;
  return at;
}

static AllocationResult yk_v8_result(Address at) {
  return AllocationResult::FromObject(HeapObject::FromAddress(at));
}

AllocationResult MainAllocator::AllocateRawSlow(int size_in_bytes, AllocationAlignment,
                                                AllocationOrigin) {
  return yk_v8_result(yk_v8_allocate(size_in_bytes, false));
}

// A read-only page, as V8's memory allocator makes one: its metadata at its start (the chunk's
// header first), its objects from V8's object start. V8's read-only space allocates in it and
// keeps it in its page list, which the snapshot's serializer walks.
ReadOnlyPageMetadata* MemoryAllocator::AllocateReadOnlyPage(ReadOnlySpace* space, Address) {
  Address p = yk_v8_block(kPage, kPage);
  return new (reinterpret_cast<void*>(p)) ReadOnlyPageMetadata(
      space->heap(), space, kPage,
      p + MemoryChunkLayout::ObjectStartOffsetInMemoryChunk(RO_SPACE), p + kPage,
      VirtualMemory());
}

AllocationResult HeapAllocator::AllocateRawLargeInternal(int size_in_bytes,
                                                         AllocationType allocation,
                                                         AllocationOrigin, AllocationAlignment) {
  return yk_v8_result(yk_v8_allocate(size_in_bytes, allocation == AllocationType::kReadOnly));
}

// Pages have no permissions to set: yakcc's memory is not V8's page allocator's.
void ReadOnlySpace::SetPermissionsForPages(MemoryAllocator*, PageAllocator::Permission) {}
void WriteBarrier::MarkingSlow(Tagged<HeapObject>, HeapObjectSlot, Tagged<HeapObject>) {}
void WriteBarrier::MarkingSlow(Tagged<DescriptorArray>, int) {}
void Heap_CombinedGenerationalAndSharedBarrierSlow(Tagged<HeapObject>, Address,
                                                   Tagged<HeapObject>) {}
void LocalHeap::SafepointSlowPath() {}
void V8FileLogger::MapCreate(Tagged<Map>) {}
namespace heap {
void ZapCodeBlock(Address, int) {}
}  // namespace heap

// There is no collector during the setup. V8 collects garbage only when an allocation fails, and
// `yk_v8_allocate` never fails (it aborts when memory does), so these are never reached.
void Heap::CollectGarbage(AllocationSpace, GarbageCollectionReason, const GCCallbackFlags) {
  abort();
}
void Heap::CollectAllAvailableGarbage(GarbageCollectionReason) { abort(); }
// Nor a sweeper: there is nothing to finish sweeping.
void Heap::EnsureSweepingCompleted(SweepingForcedFinalizationMode) {}
bool Heap::CollectGarbageShared(LocalHeap*, GarbageCollectionReason) { abort(); }
// No JavaScript runs, so nothing is thrown. The one throw the setup and the snapshot reach is an
// ordered hash table's over its maximum capacity, and the deserializer's rehash keeps each table's
// capacity, so it is never reached.
Tagged<Object> Isolate::Throw(Tagged<Object>, MessageLocation*) { abort(); }
void V8::FatalProcessOutOfMemory(Isolate*, const char*, const OOMDetails&) { abort(); }

Heap* MainAllocator::space_heap() const { abort(); }
ThreadIsolation::JitPageReference ThreadIsolation::LookupJitPage(Address, size_t) { abort(); }
void ThreadIsolation::JitPageReference::UnregisterRange(base::Address, size_t) { abort(); }

}  // namespace v8::internal

namespace v8::base {
void MemoryProtectionKey::SetPermissionsForKey(int, Permission) { abort(); }
// One thread: a mutex is never contended.
Mutex::Mutex() {}
void Mutex::Lock() {}
void Mutex::Unlock() {}
void SharedMutex::LockShared() {}
void SharedMutex::UnlockShared() {}
void SharedMutex::LockExclusive() {}
void SharedMutex::UnlockExclusive() {}
}  // namespace v8::base

void V8_Fatal(const char*, ...) { abort(); }

// A zeroed isolate, as far as V8's read-only heap setup reads one: its address.
static v8::internal::Address yk_v8_new_isolate(v8::internal::SnapshotData* snapshot) {
  using namespace v8::internal;
  Address isolate = yk_v8_block(sizeof(Isolate), 64);
  Heap* heap = reinterpret_cast<Isolate*>(isolate)->heap();
  Address h = reinterpret_cast<Address>(heap);
  Address allocator = yk_v8_block(sizeof(HeapAllocator), 8);
  yk_store(h + kHeapAllocatorInHeap, allocator);
  yk_store(allocator + kLocalHeapInAllocator, yk_v8_block(4096, 8));
  yk_store(allocator + kHeapInAllocator, h);
  // Each main allocator's area is its own, empty: the fast path fails and takes the slow one.
  for (size_t a : kMainAllocators) {
    yk_store(allocator + a + kAllocationInfo, allocator + a + kOwnedAllocationInfo);
  }
  HandleScopeData* scope = reinterpret_cast<Isolate*>(isolate)->handle_scope_data();
  Address handles = yk_v8_block(kHandles, 8);
  scope->next = reinterpret_cast<Address*>(handles);
  scope->limit = reinterpret_cast<Address*>(handles + kHandles);
  scope->level = 1;
  yk_v8_metadata = yk_v8_block(sizeof(MemoryChunkMetadata), 8);
  yk_store(yk_v8_metadata + kHeapInMetadata, h);
  // The string tables, as Isolate::Init makes them (each kept in its unique_ptr).
  Isolate* i = reinterpret_cast<Isolate*>(isolate);
  yk_store(isolate + kStringTableInIsolate, reinterpret_cast<Address>(new StringTable(i)));
  yk_store(isolate + kStringForwardingTableInIsolate,
           reinterpret_cast<Address>(new StringForwardingTable(i)));
  // The read-only heap and its space, by V8's own setup, as `Isolate::Init` calls it when there
  // is no snapshot.
  // The counters, as Isolate::Init makes them first: the deserializer times itself on one.
  i->InitializeCounters();
  ReadOnlyHeap::SetUp(i, snapshot, false);
  return isolate;
}

// A zeroed isolate whose read-only heap is still to be made (by `Heap::CreateReadOnlyHeapObjects`).
extern "C" v8::internal::Address yk_v8_isolate() { return yk_v8_new_isolate(nullptr); }

// A zeroed isolate whose read-only heap is deserialized from a snapshot of `size` bytes.
extern "C" v8::internal::Address yk_v8_isolate_from(const uint8_t* bytes, uint32_t size) {
  return yk_v8_new_isolate(
      new v8::internal::SnapshotData(v8::base::Vector<const uint8_t>(bytes, size)));
}

// The isolate's heap, and its roots table: where the setup is called and what it makes.
extern "C" v8::internal::Address yk_v8_heap(v8::internal::Address isolate) {
  return reinterpret_cast<v8::internal::Address>(
      reinterpret_cast<v8::internal::Isolate*>(isolate)->heap());
}
extern "C" v8::internal::Address yk_v8_roots(v8::internal::Address isolate) {
  return reinterpret_cast<v8::internal::Address>(
      &reinterpret_cast<v8::internal::Isolate*>(isolate)->roots_table());
}

// The read-only heap's snapshot (stage A): V8's own `ReadOnlySerializer` over the heap the setup
// made, after `ReadOnlyHeap::OnCreateHeapObjectsComplete` has shrunk and sealed its space, as
// `Isolate::Init` ends the setup. Its bytes, `*size` of them; `yk_v8_isolate_from` makes an isolate
// from them.
extern "C" v8::internal::Address yk_v8_ro_serialize(v8::internal::Address isolate, uint32_t* size) {
  using namespace v8::internal;
  Isolate* i = reinterpret_cast<Isolate*>(isolate);
  i->read_only_heap()->OnCreateHeapObjectsComplete(i);
  ReadOnlySerializer serializer(i, Snapshot::SerializerFlags());
  serializer.Serialize();
  SnapshotData* data = new SnapshotData(&serializer);
  *size = static_cast<uint32_t>(data->RawData().length());
  return reinterpret_cast<Address>(data->RawData().begin());
}
