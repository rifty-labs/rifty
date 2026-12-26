00-bigalloc-rotation-c1: 4586 allocations ≥ 128 KiB, 27893 MiB, 300 calls
128 KiB–32 MiB: 5008 MiB over 408 threads; above 32 MiB: 22885 MiB
| class | allocations | MiB, all | MiB, 128 KiB–32 MiB | share of 128 KiB–32 MiB | per call MiB (128 KiB–32 MiB) | threads making them |
|---|---:|---:|---:|---:|---:|---:|
| isolated-vm, other | 322 | 2612 | 2612 | 52.2 % | 8.71 | 44 |
| … ivm::ExternalCopyString::ExternalCopyString | 300 | 2589 | 2589 | 51.7 % | | |
| … ivm::ExternalCopyArrayBuffer::ExternalCopyArrayBuffer | 22 | 24 | 24 | 0.5 % | | |
| V8 / Node internal | 3192 | 2150 | 2150 | 42.9 % | 7.17 | 406 |
| ArrayBuffer, guest code | 800 | 246 | 246 | 4.9 % | 0.82 | 251 |
| ArrayBuffer, the worker JS | 22 | 1851 | 0 | 0.0 % | 0.00 | 0 |
| ArrayBuffer, copied in by isolated-vm | 250 | 21034 | 0 | 0.0 % | 0.00 | 0 |
| … ivm::ExternalCopyArrayBuffer::CopyInto | 250 | 21034 | 0 | 0.0 % | | |

By thread (name, digits → N):
- MainThread / ArrayBuffer, copied in by isolated-vm: 250, 21034 MiB
- MainThread / isolated-vm, other: 322, 2612 MiB
- MainThread / V8 / Node internal: 2792, 2090 MiB
- MainThread / ArrayBuffer, the worker JS: 22, 1851 MiB
- MainThread / ArrayBuffer, guest code: 800, 246 MiB
- V8Worker / V8 / Node internal: 400, 59 MiB

Top 14 call sites (first 5 frames):
- 250 × 21034 MiB  ArrayBuffer, copied in by isolated-vm :: node:v8::internal::Heap::AllocateExternalBackingStore < node:v8::internal::BackingStore::Allocate < node:v8::internal::Factory::NewJSArrayBufferAndBackingStore < node:v8::ArrayBuffer::New < ivm:ivm::ExternalCopyArrayBuffer::CopyInto
- 300 × 2589 MiB  isolated-vm, other :: ivm:ivm::ExternalCopyString::ExternalCopyString < ivm:ivm::CodeCompilerHolder::CodeCompilerHolder < ivm:void ivm::FunctorRunners::RunCatchValue<ivm::ThreePhaseTask::Run<> < ivm:ivm::detail::CallbackMaker<v8::Local<>  < ?:
- 22 × 1851 MiB  ArrayBuffer, the worker JS :: node:node::NodeArrayBufferAllocator::Allocate < node:v8::internal::Heap::AllocateExternalBackingStore < node:v8::internal::BackingStore::Allocate < node:v8::internal:: < node:v8::internal::Builtin_ArrayBufferConstructor
- 176 × 701 MiB  V8 / Node internal :: node:node::fs::ReadFileUtf8 < ?:
- 50 × 400 MiB  V8 / Node internal :: node:v8::internal::JsonStringifier::Extend < node:v8::internal::JsonStringifier::SerializeSmi < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Stringify
- 150 × 256 MiB  V8 / Node internal :: node:v8::internal::JsonStringifier::Extend < node:void v8::internal::JsonStringifier::AppendSubstring<> < node:bool v8::internal::JsonStringifier::SerializeString<> < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<>
- 800 × 246 MiB  ArrayBuffer, guest code :: node:v8::internal::Heap::AllocateExternalBackingStore < node:v8::internal::BackingStore::Allocate < node:v8::internal:: < node:v8::internal::Builtin_ArrayBufferConstructor < node:Builtins_CEntry_Return1_ArgvOnStack_BuiltinExit
- 454 × 126 MiB  V8 / Node internal :: node:v8::internal::AlignedAllocWithRetry < node:v8::internal::StringTable::Data::Resize < node:v8::internal::StringTable::EnsureCapacity < node:v8::internal::DirectHandle<> v8::internal::StringTable::LookupKey<> < node:v8::internal::Handle<> v8::internal::FactoryBase<>::InternalizeStringWithKey<>
- 100 × 125 MiB  V8 / Node internal :: node:v8::internal::JsonStringifier::Extend < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Stringify
- 556 × 104 MiB  V8 / Node internal :: node:v8::internal::Deserializer<>::ReadObject < node:int v8::internal::Deserializer<>::ReadSingleBytecodeData<> < node:v8::internal::Deserializer<>::ReadObject < node:int v8::internal::Deserializer<>::ReadSingleBytecodeData<> < node:v8::internal::Deserializer<>::ReadObject
- 50 × 50 MiB  V8 / Node internal :: node:v8::base::SmallVector<>::Grow < node:v8::base::SmallVector<> v8::internal::String::CalculateLineEndsVector<> < node:v8::internal::Handle<> v8::internal::String::CalculateLineEnds<> < node:void v8::internal::Script::InitLineEndsInternal<> < node:v8::internal::Script::GetLineNumber
- 278 × 35 MiB  V8 / Node internal :: node:v8::internal::AlignedAllocWithRetry < node:v8::internal::StringTable::Data::Resize < node:v8::internal::StringTable::EnsureCapacity < node:v8::internal::DirectHandle<> v8::internal::StringTable::LookupKey<> < node:v8::internal::Deserializer<>::PostProcessNewObject
- 122 × 31 MiB  V8 / Node internal :: node:v8::internal::LiteralBuffer::ExpandBuffer < node:v8::internal::Scanner::ScanString < node:v8::internal::Scanner::Next < node:v8::internal::ParserBase<>::ParseVariableDeclarations < node:v8::internal::ParserBase<>::ParseVariableStatement
- 38 × 30 MiB  V8 / Node internal :: node:v8::internal::SnapshotByteSink::PutRaw < node:v8::internal::Serializer::ObjectSerializer::OutputRawData < node:v8::internal::Serializer::ObjectSerializer::Serialize < node:v8::internal::CodeSerializer::SerializeObjectImpl < node:v8::internal::Serializer::ObjectSerializer::VisitPointers
01-bigalloc-runCode-c1: 3080 allocations ≥ 128 KiB, 5890 MiB, 200 calls
128 KiB–32 MiB: 5890 MiB over 221 threads; above 32 MiB: 0 MiB
| class | allocations | MiB, all | MiB, 128 KiB–32 MiB | share of 128 KiB–32 MiB | per call MiB (128 KiB–32 MiB) | threads making them |
|---|---:|---:|---:|---:|---:|---:|
| V8 / Node internal | 2860 | 4142 | 4142 | 70.3 % | 20.71 | 221 |
| isolated-vm, other | 220 | 1747 | 1747 | 29.7 % | 8.74 | 40 |
| … ivm::ExternalCopyString::ExternalCopyString | 200 | 1726 | 1726 | 29.3 % | | |
| … ivm::ExternalCopyArrayBuffer::ExternalCopyArrayBuffer | 20 | 22 | 22 | 0.4 % | | |

By thread (name, digits → N):
- MainThread / V8 / Node internal: 2860, 4142 MiB
- MainThread / isolated-vm, other: 220, 1747 MiB

Top 14 call sites (first 5 frames):
- 200 × 1726 MiB  isolated-vm, other :: ivm:ivm::ExternalCopyString::ExternalCopyString < ivm:ivm::CodeCompilerHolder::CodeCompilerHolder < ivm:void ivm::FunctorRunners::RunCatchValue<ivm::ThreePhaseTask::Run<> < ivm:ivm::detail::CallbackMaker<v8::Local<>  < ?:
- 200 × 1600 MiB  V8 / Node internal :: node:v8::internal::JsonStringifier::Extend < node:v8::internal::JsonStringifier::SerializeSmi < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Stringify
- 600 × 1025 MiB  V8 / Node internal :: node:v8::internal::JsonStringifier::Extend < node:void v8::internal::JsonStringifier::AppendSubstring<> < node:bool v8::internal::JsonStringifier::SerializeString<> < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<>
- 160 × 638 MiB  V8 / Node internal :: node:node::fs::ReadFileUtf8 < ?:
- 400 × 500 MiB  V8 / Node internal :: node:v8::internal::JsonStringifier::Extend < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Stringify
- 280 × 70 MiB  V8 / Node internal :: node:v8::internal::AlignedAllocWithRetry < node:v8::internal::StringTable::Data::Resize < node:v8::internal::StringTable::EnsureCapacity < node:v8::internal::DirectHandle<> v8::internal::StringTable::LookupKey<> < node:v8::internal::Handle<> v8::internal::FactoryBase<>::InternalizeStringWithKey<>
- 360 × 68 MiB  V8 / Node internal :: node:v8::internal::Deserializer<>::ReadObject < node:int v8::internal::Deserializer<>::ReadSingleBytecodeData<> < node:v8::internal::Deserializer<>::ReadObject < node:int v8::internal::Deserializer<>::ReadSingleBytecodeData<> < node:v8::internal::Deserializer<>::ReadObject
- 200 × 50 MiB  V8 / Node internal :: node:v8::internal::JsonStringifier::Extend < node:bool v8::internal::JsonStringifier::SerializeString<> < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<> < node:v8::internal::JsonStringifier::Result v8::internal::JsonStringifier::Serialize_<>
- 40 × 31 MiB  V8 / Node internal :: node:v8::internal::SnapshotByteSink::PutRaw < node:v8::internal::Serializer::ObjectSerializer::OutputRawData < node:v8::internal::Serializer::ObjectSerializer::Serialize < node:v8::internal::CodeSerializer::SerializeObjectImpl < node:v8::internal::Serializer::ObjectSerializer::VisitPointers
- 180 × 23 MiB  V8 / Node internal :: node:v8::internal::AlignedAllocWithRetry < node:v8::internal::StringTable::Data::Resize < node:v8::internal::StringTable::EnsureCapacity < node:v8::internal::DirectHandle<> v8::internal::StringTable::LookupKey<> < node:v8::internal::Deserializer<>::PostProcessNewObject
- 20 × 22 MiB  V8 / Node internal :: node:v8::internal::SerializedData::AllocateData < node:v8::internal::SerializedCodeData::SerializedCodeData < node:v8::internal::CodeSerializer::Serialize < ivm:ivm::CompileScriptRunner::Phase2 < ivm:?+0x7bfc9
- 20 × 22 MiB  isolated-vm, other :: ivm:ivm::ExternalCopyArrayBuffer::ExternalCopyArrayBuffer < ivm:ivm::CodeCompilerHolder::SaveCachedData < ivm:ivm::CompileScriptRunner::Phase2 < ivm:?+0x7bfc9 < ivm:ivm::ThreePhaseTask::Phase2Runner::Run
- 80 × 15 MiB  V8 / Node internal :: node:v8::internal::IdentityMap<>::NewPointerArray < node:v8::internal::IdentityMapBase::Resize < node:v8::internal::IdentityMapBase::InsertEntry < node:v8::internal::Serializer::ObjectSerializer::SerializePrologue < node:v8::internal::Serializer::ObjectSerializer::SerializeObject
- 40 × 11 MiB  V8 / Node internal :: node:_uhash_rehash < node:uhash_puti_78 < node:icu_78::LikelySubtagsData::readLSREncodedStrings < node:icu_78::LikelySubtagsData::load < node:icu_78::LikelySubtags::initLikelySubtags
