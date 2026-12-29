// The host Node's src/crypto/*.cc compile against here instead of V8, libuv and node::Environment
// (ADR-0630). Every header those files include by quotes and that deps/ncrypto or
// src/crypto does not provide resolves to this one (generate-node-crypto.mjs writes the forwards).
// A `v8::Local` is an index into the JS side's handle table (node-crypto/host.ts); a call from JS
// owns the handles and byte copies made during it. Declares only what those files name: an
// unlisted V8 member is a compile error, not a silent stand-in.
#ifndef RIFTY_NODE_HOST_H_
#define RIFTY_NODE_HOST_H_

#include <atomic>
#include <cinttypes>
#include <climits>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <type_traits>
#include <unordered_map>
#include <utility>
#include <vector>

#include <strings.h>
#include <sys/stat.h>

#include "ncrypto.h"

using Handle = uint32_t;
#define HOST(ret, name, ...) \
  extern "C" __attribute__((import_module("node"), import_name(#name))) ret host_##name(__VA_ARGS__)
HOST(Handle, argument, Handle);  // `undefined`, `null` and booleans as the fixed handles below
HOST(uint32_t, kind, Handle);
HOST(double, number, Handle);
HOST(Handle, from_number, double);
HOST(Handle, from_bigint, double);
HOST(Handle, from_utf8, const char*, size_t);
HOST(Handle, encode, const char*, size_t, int encoding);
HOST(size_t, decode, Handle, int encoding);  // bytes; `take` copies them out
HOST(void, take, char*);
HOST(size_t, byte_length, Handle);
HOST(void, read_bytes, Handle, char*);
HOST(void, write_bytes, Handle, const char*);
HOST(Handle, new_array_buffer, const void*, size_t);
HOST(Handle, new_buffer, Handle array_buffer, size_t offset, size_t length);
HOST(Handle, new_array, const Handle*, size_t);
HOST(Handle, new_object, Handle proto, const Handle* names, const Handle* values, size_t);
HOST(Handle, get, Handle, Handle key);
HOST(void, set, Handle, Handle key, Handle value);
HOST(Handle, to_string, Handle);
HOST(Handle, new_error, int type, Handle message);
HOST(void, throw_error, Handle);
HOST(bool, has_caught);
HOST(Handle, caught);  // takes the pending exception
HOST(Handle, new_class, void* callback);
HOST(void, class_name, Handle cls, Handle name);
HOST(void, set_method, Handle target, const char* name, void* callback);
HOST(void, set_proto_method, Handle cls, const char* name, void* callback);
HOST(Handle, new_method, void* callback);
HOST(void, set_proto_getter, Handle cls, Handle name, Handle getter);
HOST(Handle, call, Handle fn, Handle self, const Handle*, size_t);
HOST(Handle, construct, Handle fn, const Handle*, size_t);
HOST(bool, instance_of, Handle value, Handle cls);
HOST(Handle, persist, Handle);
HOST(void, unpersist, Handle);
HOST(Handle, symbol, const char* name);
HOST(Handle, new_date, double ms);
HOST(bool, has, Handle, Handle key);
HOST(size_t, string_length, Handle);
HOST(void, set_proto_value, Handle cls, Handle name, Handle value);
HOST(void, set_proto_accessor, Handle cls, Handle name, Handle getter, Handle setter);
HOST(void, inherit, Handle cls, Handle parent);
HOST(Handle, new_with, Handle cls);  // an instance no constructor of the program's ran for
// A wrapper's internal fields: a value, or a pointer into the module.
HOST(Handle, field, Handle object, int index);
HOST(void, set_field, Handle object, int index, Handle value);
HOST(void*, pointer, Handle object, int index);
HOST(void, set_pointer, Handle object, int index, const void*);
HOST(void, stream_state, int index, int32_t value);
HOST(void, uncaught, Handle error);
HOST(double, now);
HOST(void, immediate, void* run);
HOST(void, wrap, Handle object, void* native);
HOST(void, unwrap, void* native);
HOST(void*, native, Handle object);
HOST(Handle, wrapper, void* native);
HOST(void, schedule, void* work);
HOST(void, deprecate, const char* message, const char* code);
extern "C" __attribute__((noreturn, import_module("node"), import_name("fail"))) void host_fail(
    const char* what, const char* file, int line);

// The handles every table starts with (node-crypto/host.ts keeps the same order).
enum : Handle { kEmpty, kUndefined, kNull, kTrue, kFalse, kDefaultProto };
enum Kind : uint32_t {
  kIsString = 1, kIsNumber = 2, kIsInt32 = 4, kIsUint32 = 8, kIsObject = 16, kIsFunction = 32,
  kIsArray = 64, kIsArrayBuffer = 128, kIsSharedArrayBuffer = 256, kIsView = 512, kIsBoolean = 1024,
  kIsBigInt = 2048,
};
/**
 * A copy of a JS buffer's bytes. It lives until the call from JS that made it returns, or, made by a
 * constructor, as long as the object: a synchronous job reads in `run()` what `new` was given.
 */
void* HostCallCopy(Handle bytes);
void HostFreeCopies(void* owner);
/** The bytes of a buffer C++ has just made, to be written: they reach it before any JS runs again. */
void* HostFreshBytes(Handle buffer);
void HostMarkFresh(Handle buffer);
void HostFlushFresh();

#define CHECK(x) \
  do { if (!(x)) [[unlikely]] host_fail(#x, __FILE__, __LINE__); } while (0)
#define CHECK_EQ(a, b) CHECK((a) == (b))
#define CHECK_NE(a, b) CHECK((a) != (b))
#define CHECK_LE(a, b) CHECK((a) <= (b))
#define CHECK_LT(a, b) CHECK((a) < (b))
#define CHECK_GE(a, b) CHECK((a) >= (b))
#define CHECK_GT(a, b) CHECK((a) > (b))
#define CHECK_NULL(a) CHECK((a) == nullptr)
#define CHECK_NOT_NULL(a) CHECK((a) != nullptr)
#define CHECK_IMPLIES(a, b) CHECK(!(a) || (b))
#define DCHECK(a) CHECK(a)
#define DCHECK_EQ(a, b) CHECK_EQ(a, b)
#define DCHECK_NOT_NULL(a) CHECK_NOT_NULL(a)
#define DCHECK_LE(a, b) CHECK_LE(a, b)
#define DCHECK_GE(a, b) CHECK_GE(a, b)
#define DCHECK_GT(a, b) CHECK_GT(a, b)
#define NODE_EXTERN
#define NODE_BINDING_CONTEXT_AWARE_INTERNAL(...)
#define NODE_BINDING_EXTERNAL_REFERENCE(...)
#define UNREACHABLE(...) host_fail("unreachable", __FILE__, __LINE__)
#define ABORT() UNREACHABLE()
#define USE(x) static_cast<void>(x)

namespace v8 {
class Isolate {
 public:
  static Isolate* GetCurrent() { return nullptr; }
  inline void ThrowException(auto error);
  inline auto GetCurrentContext();
};

class Context;
class Value;
class Object;
class String;
class ArrayBuffer;
class Uint8Array;
class Function;

template <class T>
class Local {
 public:
  Local() = default;
  explicit Local(Handle h) : h_(h) {}
  template <class S>
    requires std::is_base_of_v<T, S>
  Local(const Local<S>& other) : h_(other.handle()) {}
  /** A `T` is its handle (v8::Data below), so the handle's address is the object's. */
  T* operator->() const { return reinterpret_cast<T*>(&h_); }
  T* operator*() const { return operator->(); }
  bool IsEmpty() const { return h_ == kEmpty; }
  void Clear() { h_ = kEmpty; }
  Handle handle() const { return h_; }
  template <class S>
  Local<S> As() const { return Local<S>(h_); }
  bool operator==(const Local& other) const { return h_ == other.h_; }

 private:
  mutable Handle h_ = kEmpty;
};

template <class T>
class Global {
 public:
  Global() = default;
  Global(Isolate*, Local<T> value) { Reset(nullptr, value); }
  Global(Global&& other) : h_(std::exchange(other.h_, kEmpty)) {}
  Global& operator=(Global&& other) {
    Reset();
    h_ = std::exchange(other.h_, kEmpty);
    return *this;
  }
  ~Global() { Reset(); }
  void Reset() {
    if (h_ != kEmpty) host_unpersist(std::exchange(h_, kEmpty));
  }
  void Reset(Isolate*, Local<T> value) {
    Reset();
    if (!value.IsEmpty()) h_ = host_persist(value.handle());
  }
  bool IsEmpty() const { return h_ == kEmpty; }
  Local<T> Get(Isolate*) const { return Local<T>(h_); }

 private:
  Handle h_ = kEmpty;
};

template <class T>
class MaybeLocal {
 public:
  MaybeLocal() = default;
  template <class S>
  MaybeLocal(Local<S> local) : local_(local) {}
  template <class S>
  MaybeLocal(MaybeLocal<S> other) : local_(other.FromMaybe(Local<S>())) {}
  bool IsEmpty() const { return local_.IsEmpty(); }
  template <class S>
  bool ToLocal(Local<S>* out) const {
    *out = local_;
    return !local_.IsEmpty();
  }
  template <class S>
  Local<S> FromMaybe(Local<S> fallback) const { return IsEmpty() ? fallback : Local<S>(local_); }
  Local<T> ToLocalChecked() const {
    CHECK(!local_.IsEmpty());
    return local_;
  }

 private:
  Local<T> local_;
};

template <class T>
class Maybe {
 public:
  Maybe() = default;
  explicit Maybe(T value) : value_(std::move(value)) {}
  bool IsNothing() const { return !value_; }
  bool IsJust() const { return value_.has_value(); }
  bool To(T* out) const {
    if (value_) *out = *value_;
    return IsJust();
  }
  bool MoveTo(T* out) && {
    if (value_) *out = std::move(*value_);
    return IsJust();
  }
  void Check() const { CHECK(IsJust()); }
  T ToChecked() const { Check(); return *value_; }
  T FromMaybe(const T& fallback) const { return value_.value_or(fallback); }
  T FromJust() const& { Check(); return *value_; }
  T FromJust() && { Check(); return std::move(*value_); }

 private:
  std::optional<T> value_;
};
template <>
class Maybe<void> {
 public:
  explicit Maybe(bool just = false) : just_(just) {}
  bool IsNothing() const { return !just_; }
  bool IsJust() const { return just_; }
  void Check() const { CHECK(just_); }

 private:
  bool just_;
};
template <class T>
Maybe<T> Nothing() { return Maybe<T>(); }
template <class T>
Maybe<std::decay_t<T>> Just(T&& value) { return Maybe<std::decay_t<T>>(std::forward<T>(value)); }
inline Maybe<void> JustVoid() { return Maybe<void>(true); }

class Data {
 public:
  Handle h = kEmpty;
};
class Message : public Data {};
struct OOMDetails;
class ModifyCodeGenerationFromStringsResult;
class Context : public Data {
 public:
  Isolate* GetIsolate() const { return nullptr; }
  class Scope {
   public:
    explicit Scope(Local<Context>) {}
    ~Scope() {}
  };
};
class Value : public Data {
 public:
  bool Is(uint32_t kinds) const { return (host_kind(h) & kinds) != 0; }
  bool IsUndefined() const { return h == kUndefined; }
  bool IsNull() const { return h == kNull; }
  bool IsNullOrUndefined() const { return IsNull() || IsUndefined(); }
  bool IsTrue() const { return h == kTrue; }
  bool IsFalse() const { return h == kFalse; }
  bool IsBoolean() const { return Is(kIsBoolean); }
  bool IsString() const { return Is(kIsString); }
  bool IsNumber() const { return Is(kIsNumber); }
  bool IsInt32() const { return Is(kIsInt32); }
  bool IsUint32() const { return Is(kIsUint32); }
  bool IsObject() const { return Is(kIsObject); }
  bool IsFunction() const { return Is(kIsFunction); }
  bool IsArray() const { return Is(kIsArray); }
  bool IsArrayBuffer() const { return Is(kIsArrayBuffer); }
  bool IsSharedArrayBuffer() const { return Is(kIsSharedArrayBuffer); }
  bool IsArrayBufferView() const { return Is(kIsView); }
  Maybe<uint32_t> Uint32Value(Local<Context>) const {
    return Just(static_cast<uint32_t>(host_number(h)));
  }
  Maybe<int32_t> Int32Value(Local<Context>) const {
    // An earlier callback's exception waits for the call from JS to end: it is none of this value's.
    const bool earlier = host_has_caught();
    const double value = host_number(h);
    if (!earlier && host_has_caught()) return {};
    return Just(static_cast<int32_t>(value));
  }
  bool IsUint8Array() const { return Is(kIsView); }
  Maybe<int64_t> IntegerValue(Local<Context>) const {
    return Just(static_cast<int64_t>(host_number(h)));
  }
  bool BooleanValue(Isolate*) const { return h == kTrue; }
  MaybeLocal<Object> ToObject(Local<Context>) const { return Local<Object>(h); }
  MaybeLocal<String> ToString(Local<Context>) const { return Local<String>(host_to_string(h)); }
};
class Boolean : public Value {
 public:
  static Local<Boolean> New(Isolate*, bool v) { return Local<Boolean>(v ? kTrue : kFalse); }
  bool Value() const { return h == kTrue; }
};
class Number : public Value {
 public:
  static Local<Number> New(Isolate*, double v) { return Local<Number>(host_from_number(v)); }
  double Value() const { return host_number(h); }
};
class Integer : public Number {
 public:
  static Local<Integer> New(Isolate*, int32_t v) { return Local<Integer>(host_from_number(v)); }
  static Local<Integer> NewFromUnsigned(Isolate*, uint32_t v) {
    return Local<Integer>(host_from_number(v));
  }
};
class Int32 : public Integer {
 public:
  static Local<Int32> New(Isolate*, int32_t v) { return Local<Int32>(host_from_number(v)); }
  int32_t Value() const { return static_cast<int32_t>(host_number(h)); }
};
class Uint32 : public Integer {
 public:
  static Local<Uint32> New(Isolate*, uint32_t v) { return Local<Uint32>(host_from_number(v)); }
  uint32_t Value() const { return static_cast<uint32_t>(host_number(h)); }
};
class BigInt : public Value {
 public:
  static Local<BigInt> New(Isolate*, int64_t v) {
    return Local<BigInt>(host_from_bigint(static_cast<double>(v)));
  }
};
class Name : public Value {};
enum class NewStringType { kNormal, kInternalized };
class String : public Name {
 public:
  static constexpr int kMaxLength = 536870888;
  struct WriteFlags {
    enum { kNone = 0, kNullTerminate = 1 };
  };
  static Local<String> Empty(Isolate*) { return Local<String>(host_from_utf8("", 0)); }
  static MaybeLocal<String> NewFromUtf8(Isolate*, const char* data,
                                        NewStringType = NewStringType::kNormal, int length = -1) {
    return Local<String>(host_from_utf8(data, length < 0 ? strlen(data) : length));
  }
  static MaybeLocal<String> NewFromOneByte(Isolate*, const uint8_t* data,
                                           NewStringType = NewStringType::kNormal, int length = -1) {
    const auto* text = reinterpret_cast<const char*>(data);
    return Local<String>(host_encode(text, length < 0 ? strlen(text) : length, 4));
  }
  int Length() const { return static_cast<int>(host_string_length(h)); }
  size_t Utf8LengthV2(Isolate*) const;
  size_t WriteUtf8V2(Isolate*, char* out, size_t capacity, int flags) const;
};
inline Local<Value> Undefined(Isolate*) { return Local<Value>(kUndefined); }
inline Local<Value> Null(Isolate*) { return Local<Value>(kNull); }
inline Local<Boolean> True(Isolate*) { return Local<Boolean>(kTrue); }
inline Local<Boolean> False(Isolate*) { return Local<Boolean>(kFalse); }

enum PropertyAttribute { None = 0, ReadOnly = 1, DontEnum = 2, DontDelete = 4 };
class External : public Value {
 public:
  static Local<External> New(Isolate*, const void* pointer) {
    return Local<External>(host_from_number(static_cast<double>(reinterpret_cast<uintptr_t>(pointer))));
  }
};
class Symbol : public Name {};
class Object : public Value {
 public:
  static Local<Object> New(Isolate*) {
    return Local<Object>(host_new_object(kDefaultProto, nullptr, nullptr, 0));
  }
  static Local<Object> New(Isolate*, Local<v8::Value> proto, Local<Name>* names,
                           Local<v8::Value>* values, size_t n) {
    return Local<Object>(host_new_object(proto.handle(), reinterpret_cast<Handle*>(names),
                                         reinterpret_cast<Handle*>(values), n));
  }
  Maybe<bool> Set(Local<Context>, Local<v8::Value> key, Local<v8::Value> value) {
    host_set(h, key.handle(), value.handle());
    return Just(true);
  }
  Maybe<bool> Set(Local<Context>, uint32_t index, Local<v8::Value> value) {
    host_set(h, host_from_number(index), value.handle());
    return Just(true);
  }
  Maybe<bool> Has(Local<Context>, Local<v8::Value> key) const { return Just(host_has(h, key.handle())); }
  int InternalFieldCount() const { return INT_MAX; }
  Local<Data> GetInternalField(int index) const { return Local<Data>(host_field(h, index)); }
  void SetInternalField(int index, Local<Data> value) { host_set_field(h, index, value.handle()); }
  void* GetAlignedPointerFromInternalField(int index) const { return host_pointer(h, index); }
  void SetAlignedPointerInInternalField(int index, const void* p) { host_set_pointer(h, index, p); }
  MaybeLocal<v8::Value> Get(Local<Context>, Local<v8::Value> key) const {
    return Local<v8::Value>(host_get(h, key.handle()));
  }
  MaybeLocal<v8::Value> Get(Local<Context>, uint32_t index) const {
    return Local<v8::Value>(host_get(h, host_from_number(index)));
  }
};
class Array : public Object {
 public:
  static Local<Array> New(Isolate*, Local<v8::Value>* values, size_t n) {
    return Local<Array>(host_new_array(reinterpret_cast<Handle*>(values), n));
  }
  static Local<Array> New(Isolate*) { return Local<Array>(host_new_array(nullptr, 0)); }
  uint32_t Length() const {
    return static_cast<uint32_t>(host_number(host_get(h, host_from_utf8("length", 6))));
  }
};
class Date : public Object {
 public:
  static MaybeLocal<v8::Value> New(Local<Context>, double ms) {
    return Local<v8::Value>(host_new_date(ms));
  }
};
class Function : public Object {
 public:
  MaybeLocal<Object> NewInstance(Local<Context> context) const { return NewInstance(context, 0, nullptr); }
  MaybeLocal<Object> NewInstance(Local<Context>, int argc, Local<v8::Value>* argv) const {
    return Local<Object>(host_construct(h, reinterpret_cast<Handle*>(argv), argc));
  }
  MaybeLocal<v8::Value> Call(Local<Context>, Local<v8::Value> self, int argc,
                             Local<v8::Value>* argv) const {
    HostFlushFresh();
    return Local<v8::Value>(host_call(h, self.handle(), reinterpret_cast<Handle*>(argv), argc));
  }
};

enum class BackingStoreInitializationMode { kZeroInitialized, kUninitialized };
enum class BackingStoreOnFailureMode { kReturnNull, kOutOfMemory };
class BackingStore {
 public:
  using Deleter = void (*)(void*, size_t, void*);
  BackingStore(void* data, size_t n, Deleter deleter, void* deleter_data)
      : data_(data), size_(n), deleter_(deleter), deleter_data_(deleter_data) {}
  ~BackingStore() { deleter_(data_, size_, deleter_data_); }
  void* Data() const { return data_; }
  size_t ByteLength() const { return size_; }

 private:
  void* data_;
  size_t size_;
  Deleter deleter_;
  void* deleter_data_;
};
class ArrayBuffer : public Object {
 public:
  static std::unique_ptr<BackingStore> NewBackingStore(
      Isolate*, size_t n,
      BackingStoreInitializationMode = BackingStoreInitializationMode::kZeroInitialized,
      BackingStoreOnFailureMode = BackingStoreOnFailureMode::kOutOfMemory) {
    return NewBackingStore(calloc(n ? n : 1, 1), n, [](void* p, size_t, void*) { free(p); }, nullptr);
  }
  static std::unique_ptr<BackingStore> NewBackingStore(void* data, size_t n,
                                                       BackingStore::Deleter deleter,
                                                       void* deleter_data) {
    return std::make_unique<BackingStore>(data, n, deleter, deleter_data);
  }
  static Local<ArrayBuffer> New(Isolate*, size_t n) {
    return Local<ArrayBuffer>(host_new_array_buffer(nullptr, n));
  }
  // The bytes move into the program's heap: nothing here writes a store it has handed over.
  static Local<ArrayBuffer> New(Isolate*, const std::shared_ptr<BackingStore>& store) {
    return Local<ArrayBuffer>(host_new_array_buffer(store->Data(), store->ByteLength()));
  }
  size_t ByteLength() const { return host_byte_length(h); }
  void* Data() const { return HostCallCopy(h); }
};
class SharedArrayBuffer : public ArrayBuffer {};
/** `Buffer()->Data()` is a copy of the viewed bytes alone, so the offset into it is 0. */
class ArrayBufferView : public Object {
 public:
  size_t ByteOffset() const { return 0; }
  size_t ByteLength() const { return host_byte_length(h); }
  Local<ArrayBuffer> Buffer() const { return Local<ArrayBuffer>(h); }
  size_t CopyContents(void* out, size_t n) const {
    const size_t size = std::min(n, ByteLength());
    memcpy(out, HostCallCopy(h), size);
    return size;
  }
};
class Uint8Array : public ArrayBufferView {
 public:
  static Local<Uint8Array> New(Local<ArrayBuffer> ab, size_t offset, size_t n) {
    return Local<Uint8Array>(host_new_buffer(ab.handle(), offset, n));
  }
};

class HandleScope {
 public:
  explicit HandleScope(Isolate*) {}
  ~HandleScope() {}
};
class EscapableHandleScope : public HandleScope {
 public:
  using HandleScope::HandleScope;
  template <class T>
  Local<T> Escape(Local<T> value) { return value; }
  template <class T>
  MaybeLocal<T> EscapeMaybe(MaybeLocal<T> value) { return value; }
};
template <class T>
class LocalVector : public std::vector<Local<T>> {
 public:
  explicit LocalVector(Isolate*) {}
  LocalVector(Isolate*, size_t n) : std::vector<Local<T>>(n) {}
};

class Exception {
 public:
  static Local<Value> Error(Local<String> m) { return Local<Value>(host_new_error(0, m.handle())); }
  static Local<Value> TypeError(Local<String> m) { return Local<Value>(host_new_error(1, m.handle())); }
  static Local<Value> SyntaxError(Local<String> m) { return Local<Value>(host_new_error(3, m.handle())); }
  static Local<Value> RangeError(Local<String> m) { return Local<Value>(host_new_error(2, m.handle())); }
};

class ReturnValue {
 public:
  explicit ReturnValue(Handle* slot) : slot_(slot) {}
  void Set(bool v) { *slot_ = v ? kTrue : kFalse; }
  void Set(int32_t v) { *slot_ = host_from_number(v); }
  void Set(uint32_t v) { *slot_ = host_from_number(v); }
  void Set(double v) { *slot_ = host_from_number(v); }
  template <class T>
  void Set(Local<T> v) { *slot_ = v.IsEmpty() ? kUndefined : v.handle(); }
  void SetEmptyString() { *slot_ = host_from_utf8("", 0); }
  void SetUndefined() { *slot_ = kUndefined; }
  void SetNull() { *slot_ = kNull; }

 private:
  Handle* slot_;
};
/** `first`: the handle of `args[0]`; the rest follow it. `first - 1` is `this`. */
template <class T>
class FunctionCallbackInfo {
 public:
  FunctionCallbackInfo(Handle first, int length, bool construct, Handle* result)
      : first_(first), length_(length), construct_(construct), result_(result) {}
  int Length() const { return length_; }
  Local<Value> operator[](int i) const {
    return Local<Value>(i < length_ ? host_argument(first_ + i) : static_cast<Handle>(kUndefined));
  }
  Local<Object> This() const { return Local<Object>(first_ - 1); }
  bool IsConstructCall() const { return construct_; }
  Isolate* GetIsolate() const { return nullptr; }
  v8::ReturnValue GetReturnValue() const { return v8::ReturnValue(result_); }

 private:
  Handle first_;
  int length_;
  bool construct_;
  Handle* result_;
};
using FunctionCallback = void (*)(const FunctionCallbackInfo<Value>&);
struct FastApiCallbackOptions {
  Isolate* isolate;
};
class CFunction {
 public:
  static CFunction Make(auto) { return {}; }
};

class FunctionTemplate;
class Signature : public Data {
 public:
  static Local<Signature> New(Isolate*, Local<FunctionTemplate>) { return {}; }
};
enum class ConstructorBehavior { kThrow, kAllow };
enum class SideEffectType { kHasNoSideEffect, kHasSideEffect };
/** `instances`: the class its accessors go on (on the prototype; Node reads them off the handle). */
class ObjectTemplate {
 public:
  explicit ObjectTemplate(Handle instances) : instances_(instances) {}
  ObjectTemplate* operator->() { return this; }
  void SetInternalFieldCount(int) {}
  MaybeLocal<Object> NewInstance(Local<Context>) const { return Local<Object>(host_new_with(instances_)); }
  void Set(Local<Name> name, Local<Data> value) {
    host_set_proto_value(instances_, name.handle(), value.handle());
  }
  void Set(Isolate*, const char* name, Local<Data> value) {
    host_set_proto_value(instances_, host_from_utf8(name, strlen(name)), value.handle());
  }
  void SetAccessorProperty(Local<Name> name, Local<FunctionTemplate> getter,
                           Local<FunctionTemplate>, PropertyAttribute);

 private:
  Handle instances_;
};
class FunctionTemplate : public Data {
 public:
  static Local<FunctionTemplate> New(Isolate*, FunctionCallback fn, Local<Value> = {},
                                     Local<Signature> = {}, int = 0,
                                     ConstructorBehavior = ConstructorBehavior::kThrow,
                                     SideEffectType = SideEffectType::kHasSideEffect) {
    return Local<FunctionTemplate>(host_new_method(reinterpret_cast<void*>(fn)));
  }
  ObjectTemplate InstanceTemplate() const { return ObjectTemplate(h); }
  ObjectTemplate PrototypeTemplate() const { return ObjectTemplate(h); }
  void SetClassName(Local<String> name) { host_class_name(h, name.handle()); }
  /** A static member of the constructor. */
  void Set(Local<Name> name, Local<Data> value) { host_set(h, name.handle(), value.handle()); }
  void Inherit(Local<FunctionTemplate> parent) {
    if (!parent.IsEmpty()) host_inherit(h, parent.handle());
  }
  MaybeLocal<Function> GetFunction(Local<Context>) const { return Local<Function>(h); }
  bool HasInstance(Local<Value> value) const { return host_instance_of(value.handle(), h); }
};

inline void ObjectTemplate::SetAccessorProperty(Local<Name> name, Local<FunctionTemplate> getter,
                                                Local<FunctionTemplate> setter, PropertyAttribute) {
  if (setter.IsEmpty()) host_set_proto_getter(instances_, name.handle(), getter.handle());
  else host_set_proto_accessor(instances_, name.handle(), getter.handle(), setter.handle());
}
/** Objects of one shape: `names`, and per object the values that are there. */
class DictionaryTemplate : public Data {
 public:
  template <size_t n>
  static Local<DictionaryTemplate> New(Isolate*, const std::string_view (&names)[n]) {
    std::vector<Handle> keys;
    for (const auto& name : names) keys.push_back(host_from_utf8(name.data(), name.size()));
    return Local<DictionaryTemplate>(host_new_array(keys.data(), keys.size()));
  }
  template <size_t n>
  MaybeLocal<Object> NewInstance(Local<Context> context, MaybeLocal<Value> (&values)[n]) const {
    Local<Object> object = Object::New(nullptr);
    for (size_t i = 0; i < n; i++) {
      Local<Value> value;
      if (values[i].ToLocal(&value))
        host_set(object.handle(), host_get(h, host_from_number(static_cast<double>(i))), value.handle());
    }
    return object;
  }
};

class TryCatch {
 public:
  explicit TryCatch(Isolate*) : earlier_(host_has_caught()) {}
  bool HasCaught() const { return !earlier_ && host_has_caught(); }
  bool CanContinue() const { return true; }
  bool HasTerminated() const { return false; }
  void ReThrow() {}
  Local<Value> Exception() const;

 private:
  /** Of a callback before this block. */
  const bool earlier_;
};

inline void Isolate::ThrowException(auto error) { host_throw_error(error.handle()); }
/** One, and never empty: Node's C++ gives up without it. */
inline auto Isolate::GetCurrentContext() { return Local<Context>(kUndefined); }
}  // namespace v8

namespace node {
class Environment;
class Mutex {
 public:
  class ScopedLock {
   public:
    explicit ScopedLock(const Mutex&) {}
    ~ScopedLock() {}
  };
};

struct DebugSealHandleScope {
  DebugSealHandleScope() {}
  ~DebugSealHandleScope() {}
};
template <class T>
constexpr size_t arraysize(const T&) { return std::extent_v<T>; }
template <class T>
T MultiplyWithOverflowCheck(T a, T b) {
  T out;
  CHECK(!__builtin_mul_overflow(a, b, &out));
  return out;
}
inline bool StringEqualNoCase(const char* a, const char* b) { return strcasecmp(a, b) == 0; }
template <class T>
T FromV8Value(v8::Local<v8::Value> value) { return static_cast<T>(host_number(value.handle())); }
inline char ToUpper(char c) { return c >= 'a' && c <= 'z' ? c - 'a' + 'A' : c; }
inline std::string ToUpper(std::string_view text) {
  std::string out(text);
  for (char& c : out) c = ToUpper(c);
  return out;
}
inline char ToLower(char c) { return c >= 'A' && c <= 'Z' ? c - 'A' + 'a' : c; }
template <class Fn>
class ScopeLeave {
 public:
  explicit ScopeLeave(Fn&& fn) : fn_(std::move(fn)) {}
  ~ScopeLeave() { fn_(); }

 private:
  Fn fn_;
};
template <class Fn>
ScopeLeave<Fn> OnScopeLeave(Fn&& fn) { return ScopeLeave<Fn>(std::move(fn)); }
template <class T, void (*function)(T*)>
struct FunctionDeleter {
  void operator()(T* pointer) const { function(pointer); }
};
template <class T, void (*function)(T*)>
using DeleteFnPtr = std::unique_ptr<T, FunctionDeleter<T, function>>;

enum encoding { ASCII, UTF8, BASE64, UCS2, BINARY, HEX, BUFFER, BASE64URL, LATIN1 = BINARY };
encoding ParseEncoding(v8::Isolate*, v8::Local<v8::Value> name, encoding fallback);
inline encoding ParseEncoding(v8::Isolate* isolate, v8::Local<v8::Value> name,
                              v8::Local<v8::Value> id, encoding fallback) {
  if (id->IsUint32()) return static_cast<encoding>(id.As<v8::Uint32>()->Value());
  return ParseEncoding(isolate, name, fallback);
}

inline encoding ParseEncoding(v8::Isolate* isolate, v8::Local<v8::Value> name) {
  return ParseEncoding(isolate, name, LATIN1);
}

class Utf8Value {
 public:
  Utf8Value(v8::Isolate*, v8::Local<v8::Value> value);
  const char* operator*() const { return text_.c_str(); }
  const char* out() const { return text_.c_str(); }
  size_t length() const { return text_.size(); }
  const std::string& ToString() const { return text_; }
  std::string_view ToStringView() const { return text_; }
  bool operator==(const char* other) const { return text_ == other; }

 private:
  std::string text_;
};
template <class T, size_t kStack = 1024>
class MaybeStackBuffer {
 public:
  MaybeStackBuffer() = default;
  explicit MaybeStackBuffer(size_t n) : items_(n) {}
  const T* operator*() const { return items_.data(); }
  void AllocateSufficientStorage(size_t n) { items_.resize(n); }
  void SetLength(size_t n) { items_.resize(n); }
  T* out() { return items_.data(); }
  T* operator*() { return items_.data(); }
  size_t length() const { return items_.size(); }
  T& operator[](size_t i) { return items_[i]; }

 private:
  std::vector<T> items_;
};

inline v8::Local<v8::String> OneByteString(v8::Isolate*, const char* data, int n = -1) {
  return v8::Local<v8::String>(
      host_encode(data, n < 0 ? strlen(data) : static_cast<size_t>(n), LATIN1));
}
inline v8::Local<v8::String> OneByteString(v8::Isolate*, const unsigned char* data, int n = -1) {
  return OneByteString(nullptr, reinterpret_cast<const char*>(data), n);
}
inline v8::Local<v8::String> OneByteString(v8::Isolate*, std::string_view text) {
  return OneByteString(nullptr, text.data(), static_cast<int>(text.size()));
}
#define FIXED_ONE_BYTE_STRING(isolate, literal) node::OneByteString(isolate, literal)
inline v8::MaybeLocal<v8::Value> ToV8Value(v8::Local<v8::Context>, std::string_view text,
                                           v8::Isolate* = nullptr) {
  return v8::Local<v8::Value>(host_from_utf8(text.data(), text.size()));
}
v8::MaybeLocal<v8::Value> ToV8Value(v8::Local<v8::Context>, const std::vector<std::string>& items,
                                    v8::Isolate* = nullptr);

template <class T>
decltype(auto) PrintfArg(const T& arg) {
  if constexpr (requires { arg.ToStringView(); }) return arg.ToStringView().data();
  else if constexpr (requires { arg.c_str(); }) return arg.c_str();
  else return arg;
}
/** node::SPrintF over the C formatter: every format here is a literal with %s, %d or %u. */
template <class... Args>
std::string SPrintF(std::string_view literal, const Args&... args) {
  std::string format(literal);
  if constexpr (sizeof...(args) == 0) return format;
  else {
    std::string out(snprintf(nullptr, 0, format.c_str(), PrintfArg(args)...), '\0');
    snprintf(out.data(), out.size() + 1, format.c_str(), PrintfArg(args)...);
    return out;
  }
}

class MemoryTracker {
 public:
  void TrackField(const char*, const auto&) {}
  void TrackFieldWithSize(const char*, size_t, const char* = nullptr) {}
};
class MemoryRetainer {
 public:
  virtual ~MemoryRetainer() = default;
  virtual void MemoryInfo(MemoryTracker*) const = 0;
  virtual const char* MemoryInfoName() const = 0;
  virtual size_t SelfSize() const = 0;
};
#define SET_MEMORY_INFO_NAME(name) \
  inline const char* MemoryInfoName() const override { return #name; }
#define SET_SELF_SIZE(klass) \
  inline size_t SelfSize() const override { return sizeof(klass); }
#define SET_NO_MEMORY_INFO() \
  inline void MemoryInfo(node::MemoryTracker*) const override {}

class ExternalReferenceRegistry {
 public:
  void Register(v8::FunctionCallback) {}
  void Register(const v8::CFunction&) {}
};
class PermissionStub {
 public:
  bool enabled() const { return false; }
};
namespace permission {
enum class PermissionScope { kWorkerThreads };
}

/** Node's command line, at its defaults. */
namespace per_process {
struct Options {
  bool force_fips_crypto = false, enable_fips_crypto = false, openssl_legacy_provider = false;
  int64_t secure_heap = 0, secure_heap_min = 2;
  bool use_system_ca = false, use_openssl_ca = false, use_bundled_ca = false, ssl_openssl_cert_store = false;
};

inline void Debug(auto...) {}
inline Options options;
inline Options* cli_options = &options;
inline Mutex cli_options_mutex;
}  // namespace per_process
typedef int uv_once_t;
#define UV_ONCE_INIT 0
inline void uv_once(uv_once_t* guard, void (*init)()) {
  if (!(*guard)++) init();
}

enum class DebugCategory { CRYPTO };
template <class... Args>
void Debug(const Args&...) {}
template <class... Args>
void FPrintF(FILE*, const char*, const Args&...) {}
enum { UV_EINVAL = -22, UV_EPROTO = -71, UV_ENOBUFS = -105, UV_EBUSY = -16, UV_EOF = -4095, UV_ENOENT = -2 };
struct uv_buf_t {
  char* base;
  size_t len;
};
inline uv_buf_t uv_buf_init(char* base, unsigned int len) { return {base, len}; }
struct uv_stream_t;
// The host has no certificates of its own: a directory of them is never there.
struct uv_fs_t { void* ptr; };
struct uv_dirent_t { const char* name; int type; };
using uv_stat_t = struct stat;
inline int uv_fs_scandir(void*, uv_fs_t*, const char*, int, void*) { return UV_ENOENT; }
inline int uv_fs_scandir_next(uv_fs_t*, uv_dirent_t*) { return UV_EOF; }
inline int uv_fs_stat(void*, uv_fs_t*, const char*, void*) { return UV_ENOENT; }
inline void uv_fs_req_cleanup(uv_fs_t*) {}
inline const char* uv_strerror(int) { return "unknown error"; }
inline char* uv_strerror_r(int, char* out, size_t n) { return strncpy(out, "unknown error", n); }
using uv_thread_t = int;
inline int uv_thread_create(uv_thread_t*, void (*)(void*), void*) { return UV_EINVAL; }
inline int uv_thread_join(uv_thread_t*) { return 0; }

class Realm {
 public:
  v8::Isolate* isolate() const { return nullptr; }
};
using EVPMDPointer = DeleteFnPtr<EVP_MD, EVP_MD_free>;
#define PER_REALM_VALUES(V)                                                                     \
  V(crypto_key_object_handle_constructor, v8::FunctionTemplate)                                 \
  V(crypto_key_object_private_constructor, v8::Function)                                        \
  V(crypto_key_object_public_constructor, v8::Function)                                         \
  V(crypto_key_object_secret_constructor, v8::Function)                                         \
  V(cipherinfo_template, v8::DictionaryTemplate)                                                \
  V(ephemeral_key_template, v8::DictionaryTemplate)                                             \
  V(secure_context_constructor_template, v8::FunctionTemplate)                                  \
  V(tls_wrap_constructor_function, v8::Function)                                                \
  V(x509_constructor_template, v8::FunctionTemplate)                                            \
  V(x509_dictionary_template, v8::DictionaryTemplate)
#include "env_properties.h"
struct MemoryAccounterStub {
  void Increase(v8::Isolate*, size_t) {}
  void Decrease(v8::Isolate*, size_t) {}
};
/** `internalBinding('stream_wrap').streamBaseState`: written here, read by Node's JS. */
struct StreamBaseState {
  struct Slot {
    int index;
    void operator=(auto value) { host_stream_state(index, static_cast<int32_t>(value)); }
  };
  Slot operator[](int index) { return {index}; }
};
/** A request's object with nothing on it but its fields. */
struct RequestTemplate {
  const RequestTemplate* operator->() const { return this; }
  v8::MaybeLocal<v8::Object> NewInstance(v8::Local<v8::Context>) const { return v8::Object::New(nullptr); }
};
class IsolateData {
 public:
  v8::Isolate* isolate() const { return nullptr; }
#define V(name, text) \
  v8::Local<v8::String> name() const { return OneByteString(nullptr, text); }
  PER_ISOLATE_STRING_PROPERTIES(V)
#undef V
#define V(name, text) \
  v8::Local<v8::Symbol> name() const { return v8::Local<v8::Symbol>(host_symbol(text)); }
  PER_ISOLATE_SYMBOL_PROPERTIES(V)
#undef V
};
class Environment : public IsolateData {
 public:
  static Environment* GetCurrent(v8::Isolate*) { return &current; }
  static Environment* GetCurrent(v8::Local<v8::Context>) { return &current; }
  static Environment* GetCurrent(const v8::FunctionCallbackInfo<v8::Value>&) { return &current; }
  v8::Local<v8::Context> context() const { return v8::Local<v8::Context>(kUndefined); }
  IsolateData* isolate_data() { return this; }
  v8::Local<v8::Value> GetNow() { return v8::Number::New(nullptr, host_now()); }
  /** A turn of its own, once the program's present one is over. */
  void SetImmediate(std::function<void(Environment*)> run) {
    host_immediate(new std::function<void()>([this, run = std::move(run)] { run(this); }));
  }
  bool can_call_into_js() const { return true; }
  MemoryAccounterStub* external_memory_accounter() { return &accounter_; }
  StreamBaseState stream_base_state() { return {}; }
  RequestTemplate write_wrap_template() const { return {}; }
  RequestTemplate shutdown_wrap_template() const { return {}; }
  void ThrowError(const char* text) { host_throw_error(host_new_error(0, host_from_utf8(text, strlen(text)))); }
  void ThrowTypeError(const char* text) { host_throw_error(host_new_error(1, host_from_utf8(text, strlen(text)))); }
  uv_buf_t allocate_managed_buffer(size_t n) {
    return uv_buf_init(static_cast<char*>(malloc(n ? n : 1)), n);
  }
  std::unique_ptr<v8::BackingStore> release_managed_buffer(const uv_buf_t& buf) {
    if (buf.base == nullptr) return {};
    return v8::ArrayBuffer::NewBackingStore(buf.base, buf.len, [](void* p, size_t, void*) { free(p); }, nullptr);
  }
  Environment* principal_realm() { return this; }
  void PrintSyncTrace() const {}
  bool owns_process_state() const { return true; }
  /** True once: Node's per-process latch. */
  bool EmitProcessEnvWarning() { return std::exchange(emit_env_warning_, false); }
  /** Read only to deserialize a posted KeyObject, which the host never does. */
  v8::Local<v8::Function> builtin_module_require() const { return {}; }
  PermissionStub* permission() { static PermissionStub none; return &none; }
#define V(name, type)                                                                 \
  v8::Local<type> name() const { return v8::Local<type>(name##_); }                   \
  void set_##name(v8::Local<type> value) { name##_ = host_persist(value.handle()); }  \
  Handle name##_ = kEmpty;
  PER_REALM_VALUES(V)
#undef V
  std::unordered_map<std::string, size_t> alias_to_md_id_map;
  std::vector<EVPMDPointer> evp_md_cache;
  std::vector<std::string> supported_hash_algorithms;

 private:
  MemoryAccounterStub accounter_;
  bool emit_env_warning_ = true;
  static Environment current;
};
inline v8::Maybe<bool> ProcessEmitDeprecationWarning(Environment*, const char* message,
                                                     const char* code) {
  host_deprecate(message, code);
  return v8::Just(true);
}

class BaseObject;
/**
 * A strong pointer keeps the wrapper reachable (`BaseObject::Hold`), so the program's garbage collector
 * leaves the native half alone; a detached object goes with its last strong pointer.
 */
template <class T, bool kIsWeak>
class BaseObjectPtrImpl {
 public:
  BaseObjectPtrImpl() = default;
  BaseObjectPtrImpl(std::nullptr_t) {}
  explicit BaseObjectPtrImpl(T* object) { reset(object); }
  BaseObjectPtrImpl(const BaseObjectPtrImpl& other) { reset(other.get()); }
  BaseObjectPtrImpl(BaseObjectPtrImpl&& other) : object_(std::exchange(other.object_, nullptr)) {}
  template <class S>
    requires std::is_convertible_v<S*, T*>
  BaseObjectPtrImpl(const BaseObjectPtrImpl<S, kIsWeak>& other) { reset(other.get()); }
  BaseObjectPtrImpl& operator=(const BaseObjectPtrImpl& other) {
    reset(other.get());
    return *this;
  }
  BaseObjectPtrImpl& operator=(BaseObjectPtrImpl&& other) {
    std::swap(object_, other.object_);
    return *this;
  }
  ~BaseObjectPtrImpl() { reset(); }
  inline void reset(T* object = nullptr);
  T* get() const { return object_; }
  T* operator->() const { return object_; }
  T& operator*() const { return *object_; }
  explicit operator bool() const { return object_ != nullptr; }
  bool operator==(const BaseObjectPtrImpl& other) const { return object_ == other.object_; }

 private:
  T* object_ = nullptr;
};
template <class T>
using BaseObjectPtr = BaseObjectPtrImpl<T, false>;
template <class T>
using BaseObjectWeakPtr = BaseObjectPtrImpl<T, true>;
namespace worker {
class TransferData : public MemoryRetainer {
 public:
  virtual BaseObjectPtr<BaseObject> Deserialize(Environment*, v8::Local<v8::Context>,
                                                std::unique_ptr<TransferData>) = 0;
};
}  // namespace worker
class BaseObject : public MemoryRetainer {
 public:
  enum InternalFields { kEmbedderType, kSlot, kInternalFieldCount };
  enum class TransferMode { kDisallowCloneAndTransfer = 0, kCloneable = 2 };
  BaseObject(Environment* env, v8::Local<v8::Object> object) : env_(env) {
    host_wrap(object.handle(), this);
    host_set_pointer(object.handle(), kSlot, this);
  }
  ~BaseObject() override {
    if (held_ != kEmpty) host_unpersist(held_);
    host_unwrap(this);
    HostFreeCopies(this);
  }
  Environment* env() const { return env_; }
  v8::Local<v8::Object> object() const {
    return v8::Local<v8::Object>(host_wrapper(const_cast<BaseObject*>(this)));
  }
  /** Every wrapper is weak: the host's FinalizationRegistry deletes the native half. */
  void MakeWeak() {}
  void ClearWeak() {}
  v8::Local<v8::Object> persistent() const { return object(); }
  void Hold() {
    if (holders_++ == 0) held_ = host_persist(object().handle());
  }
  void Release() {
    CHECK_GT(holders_, 0);
    if (--holders_ > 0) return;
    host_unpersist(std::exchange(held_, kEmpty));
    if (detached_) delete this;
  }
  /** Its pointers alone keep it. */
  void Detach() { detached_ = true; }
  template <int field>
  static void InternalFieldGet(const v8::FunctionCallbackInfo<v8::Value>& args) {
    args.GetReturnValue().Set(args.This()->GetInternalField(field).template As<v8::Value>());
  }
  template <int field, bool (v8::Value::*typecheck)() const>
  static void InternalFieldSet(const v8::FunctionCallbackInfo<v8::Value>& args) {
    CHECK(((*args[0])->*typecheck)());
    args.This()->SetInternalField(field, args[0]);
  }
  virtual TransferMode GetTransferMode() const { return TransferMode::kDisallowCloneAndTransfer; }
  virtual std::unique_ptr<worker::TransferData> CloneForMessaging() const { return {}; }
  template <class T>
  static T* FromJSObject(v8::Local<v8::Value> value) { return Unwrap<T>(value); }
  template <class T>
  static T* Unwrap(v8::Local<v8::Value> value) {
    return static_cast<T*>(static_cast<BaseObject*>(host_native(value.handle())));
  }

 private:
  Environment* env_;
  int holders_ = 0;
  Handle held_ = kEmpty;
  bool detached_ = false;
};
template <class T, bool kIsWeak>
void BaseObjectPtrImpl<T, kIsWeak>::reset(T* object) {
  if constexpr (!kIsWeak) {
    if (object != nullptr) object->Hold();
    if (object_ != nullptr) object_->Release();
  }
  object_ = object;
}
template <class T, class... Args>
BaseObjectPtr<T> MakeBaseObject(Args&&... args) { return BaseObjectPtr<T>(new T(std::forward<Args>(args)...)); }
#define ASSIGN_OR_RETURN_UNWRAP(ptr, value, ...)                                             \
  do {                                                                                       \
    *(ptr) = node::BaseObject::Unwrap<std::remove_reference_t<decltype(**(ptr))>>(value);    \
    if (*(ptr) == nullptr) return __VA_ARGS__;                                               \
  } while (0)

#define NODE_ASYNC_PROVIDER_TYPES(V)                                                            \
  V(PROVIDER_CIPHERREQUEST) V(PROVIDER_DERIVEBITSREQUEST) V(PROVIDER_HASHREQUEST)               \
  V(PROVIDER_KEYEXPORTREQUEST) V(PROVIDER_KEYGENREQUEST) V(PROVIDER_KEYPAIRGENREQUEST)          \
  V(PROVIDER_PBKDF2REQUEST) V(PROVIDER_SCRYPTREQUEST) V(PROVIDER_SIGNREQUEST)                   \
  V(PROVIDER_JSSTREAM) V(PROVIDER_SHUTDOWNWRAP) V(PROVIDER_TLSWRAP) V(PROVIDER_WRITEWRAP)
class AsyncWrap : public BaseObject {
 public:
#define V(name) name,
  enum ProviderType { NODE_ASYNC_PROVIDER_TYPES(V) };
#undef V
  AsyncWrap(Environment* env, v8::Local<v8::Object> object, ProviderType) : BaseObject(env, object) {}
  static inline v8::Local<v8::FunctionTemplate> GetConstructorTemplate(Environment*);
  virtual bool IsNotIndicativeOfMemoryLeakAtExit() const { return false; }
  virtual std::string diagnostic_name() const { return MemoryInfoName(); }
  static v8::Local<v8::FunctionTemplate> MakeLazilyInitializedJSTemplate(Environment*) {
    return v8::Local<v8::FunctionTemplate>(host_new_class(nullptr));
  }
  v8::Local<v8::Object> GetOwner() const {
    const Handle owner = host_get(object().handle(), env()->owner_symbol().handle());
    return owner == kUndefined ? object() : v8::Local<v8::Object>(owner);
  }
  double get_async_id() const { return id_; }
  static void GetAsyncId(const v8::FunctionCallbackInfo<v8::Value>& args) {
    const auto* wrap = Unwrap<AsyncWrap>(args.This());
    args.GetReturnValue().Set(wrap == nullptr ? -1.0 : wrap->id_);
  }
  v8::MaybeLocal<v8::Value> MakeCallback(v8::Local<v8::Name> name, int argc, v8::Local<v8::Value>* argv) {
    const Handle self = object().handle();
    return MakeCallback(v8::Local<v8::Function>(host_get(self, name.handle())), argc, argv);
  }
  v8::MaybeLocal<v8::Value> MakeCallback(v8::Local<v8::Function> fn, int argc, v8::Local<v8::Value>* argv) {
    HostFlushFresh();
    return v8::Local<v8::Value>(
        host_call(fn.handle(), object().handle(), reinterpret_cast<Handle*>(argv), argc));
  }

 private:
  /** The runtime has no async ids: this one is its own. */
  const double id_ = ++last_id_;
  inline static double last_id_ = 0;
};
inline v8::Local<v8::FunctionTemplate> AsyncWrap::GetConstructorTemplate(Environment*) {
  static const Handle cls = [] {
    const Handle made = host_new_class(nullptr);
    host_set_proto_method(made, "getAsyncId", reinterpret_cast<void*>(GetAsyncId));
    return host_persist(made);
  }();
  return v8::Local<v8::FunctionTemplate>(cls);
}
struct AsyncHooks {
  struct DefaultTriggerAsyncIdScope {
    explicit DefaultTriggerAsyncIdScope(AsyncWrap*) {}
    ~DefaultTriggerAsyncIdScope() {}
  };
};
struct PersistentToLocal {
  template <class T>
  static v8::Local<T> Default(v8::Isolate*, const v8::Global<T>& value) { return value.Get(nullptr); }
};
/** An OS handle passed over IPC: the host has none, and no stream here is an IPC pipe. */
class HandleWrap : public AsyncWrap {
 public:
  void* GetHandle() { return nullptr; }
};
struct async_context {
  double id, trigger;
};
inline v8::MaybeLocal<v8::Value> MakeCallback(v8::Isolate*, v8::Local<v8::Object> self, v8::Local<v8::String> name,
                                              int argc, v8::Local<v8::Value>* argv, async_context) {
  HostFlushFresh();
  return v8::Local<v8::Value>(host_call(host_get(self.handle(), name.handle()), self.handle(),
                                        reinterpret_cast<Handle*>(argv), argc));
}
inline v8::Maybe<void> FromV8Array(v8::Local<v8::Context> context, v8::Local<v8::Array> array,
                                   std::vector<v8::Global<v8::Value>>* out) {
  for (uint32_t i = 0; i < array->Length(); i++) {
    v8::Local<v8::Value> item;
    if (!array->Get(context, i).ToLocal(&item)) return v8::Maybe<void>();
    out->emplace_back(nullptr, item);
  }
  return v8::JustVoid();
}
enum { UV_ECANCELED = -125 };
/** The host runs scheduled work, one job a turn, on the program's own thread. */
class ThreadPoolWork {
 public:
  ThreadPoolWork(Environment*, const char*) {}
  virtual ~ThreadPoolWork() = default;
  void ScheduleWork() { host_schedule(this); }
  virtual void DoThreadPoolWork() = 0;
  virtual void AfterThreadPoolWork(int status) = 0;
};

inline v8::Local<v8::FunctionTemplate> NewFunctionTemplate(v8::Isolate*, v8::FunctionCallback fn) {
  return v8::Local<v8::FunctionTemplate>(host_new_class(reinterpret_cast<void*>(fn)));
}
inline v8::Local<v8::FunctionTemplate> NewFunctionTemplate(v8::Isolate*, v8::FunctionCallback fn,
                                                           v8::Local<v8::Signature>, v8::ConstructorBehavior,
                                                           v8::SideEffectType) {
  return v8::Local<v8::FunctionTemplate>(host_new_method(reinterpret_cast<void*>(fn)));
}
template <size_t n>
v8::MaybeLocal<v8::Object> NewDictionaryInstance(v8::Local<v8::Context> context,
                                                 v8::Local<v8::DictionaryTemplate> shape,
                                                 v8::MaybeLocal<v8::Value> (&values)[n]) {
  return shape->NewInstance(context, values);
}
enum class SetConstructorFunctionFlag { NONE, SET_CLASS_NAME };
inline void SetProtoMethod(v8::Isolate*, v8::Local<v8::FunctionTemplate> cls, const char* name,
                           v8::FunctionCallback fn) {
  host_set_proto_method(cls.handle(), name, reinterpret_cast<void*>(fn));
}
#define SetProtoMethodNoSideEffect SetProtoMethod
inline void SetMethod(v8::Local<v8::Context>, v8::Local<v8::Object> target, const char* name,
                      v8::FunctionCallback fn) {
  host_set_method(target.handle(), name, reinterpret_cast<void*>(fn));
}
#define SetMethodNoSideEffect SetMethod
inline void SetFastMethodNoSideEffect(v8::Local<v8::Context> context, v8::Local<v8::Object> target,
                                      const char* name, v8::FunctionCallback fn,
                                      const v8::CFunction*) {
  SetMethod(context, target, name, fn);
}
inline void SetConstructorFunction(v8::Local<v8::Context> context, v8::Local<v8::Object> target,
                                   v8::Local<v8::String> name,
                                   v8::Local<v8::FunctionTemplate> cls,
                                   SetConstructorFunctionFlag flag =
                                       SetConstructorFunctionFlag::SET_CLASS_NAME) {
  if (flag == SetConstructorFunctionFlag::SET_CLASS_NAME) cls->SetClassName(name);
  target->Set(context, name, cls->GetFunction(context).ToLocalChecked()).Check();
}
inline void SetConstructorFunction(v8::Local<v8::Context> context, v8::Local<v8::Object> target,
                                   const char* name, v8::Local<v8::FunctionTemplate> cls,
                                   SetConstructorFunctionFlag flag =
                                       SetConstructorFunctionFlag::SET_CLASS_NAME) {
  SetConstructorFunction(context, target, OneByteString(nullptr, name), cls, flag);
}
#define NODE_DEFINE_CONSTANT(target, constant)                                                \
  (target)                                                                                    \
      ->Set({}, node::OneByteString(nullptr, #constant),                                      \
            v8::Number::New(nullptr, static_cast<double>(constant)))                          \
      .Check()
#define TRACK_V8_FAST_API_CALL(name)

namespace Buffer {
static constexpr size_t kMaxLength = 0x1fffffffffffff;
inline bool HasInstance(v8::Local<v8::Value> value) { return value->IsArrayBufferView(); }
/** A copy, for the call that asked: only what `New(env, n)` made is written. */
inline char* Data(v8::Local<v8::Value> value) {
  void* fresh = HostFreshBytes(value.handle());
  return static_cast<char*>(fresh != nullptr ? fresh : HostCallCopy(value.handle()));
}
inline size_t Length(v8::Local<v8::Value> value) { return host_byte_length(value.handle()); }
inline v8::MaybeLocal<v8::Object> New(auto, size_t n) {
  const Handle made = host_new_buffer(host_new_array_buffer(nullptr, n), 0, n);
  HostMarkFresh(made);
  return v8::Local<v8::Object>(made);
}
inline v8::MaybeLocal<v8::Uint8Array> New(auto, v8::Local<v8::ArrayBuffer> ab, size_t offset,
                                          size_t n) {
  return v8::Local<v8::Uint8Array>(host_new_buffer(ab.handle(), offset, n));
}
inline v8::MaybeLocal<v8::Object> Copy(auto, const char* data, size_t n) {
  return v8::Local<v8::Object>(host_encode(data, n, BUFFER));
}
inline v8::MaybeLocal<v8::Object> Copy(auto env, const unsigned char* data, size_t n) {
  return Copy(env, reinterpret_cast<const char*>(data), n);
}
}  // namespace Buffer
template <class T, size_t kStack = 64>
class ArrayBufferViewContents {
 public:
  explicit ArrayBufferViewContents(v8::Local<v8::Value> value)
      : data_(static_cast<const T*>(HostCallCopy(value.handle()))),
        length_(host_byte_length(value.handle())) {}
  const T* data() const { return data_; }
  size_t length() const { return length_; }

 private:
  const T* data_;
  size_t length_;
};

class StringBytes {
 public:
  class InlineDecoder {
   public:
    v8::Maybe<void> Decode(Environment*, v8::Local<v8::String> text, encoding enc) {
      bytes_.resize(host_decode(text.handle(), enc));
      host_take(bytes_.data());
      return v8::JustVoid();
    }
    const char* out() const { return bytes_.data(); }
    size_t size() const { return bytes_.size(); }

   private:
    std::string bytes_;
  };
  static v8::Maybe<size_t> Size(v8::Isolate*, v8::Local<v8::Value> text, encoding enc) {
    return v8::Just(host_decode(text.handle(), enc));
  }
  static v8::Maybe<size_t> StorageSize(v8::Isolate* isolate, v8::Local<v8::Value> text, encoding enc) {
    return Size(isolate, text, enc);
  }
  static size_t Write(v8::Isolate*, char* out, size_t capacity, v8::Local<v8::Value> text,
                      encoding enc) {
    const size_t n = host_decode(text.handle(), enc);
    CHECK_LE(n, capacity);
    host_take(out);
    return n;
  }
  static v8::MaybeLocal<v8::Value> Encode(v8::Isolate*, const char* data, size_t n, encoding enc) {
    return v8::Local<v8::Value>(host_encode(data, n, enc));
  }
};
namespace credentials {
/** The host's environment is no source of certificates. */
inline bool SafeGetenv(const char*, std::string*) { return false; }
}  // namespace credentials
namespace errors {
/** What a callback of the program threw goes to its `uncaughtException`. */
inline void TriggerUncaughtException(v8::Isolate*, const auto& caught) {
  host_uncaught(caught.Exception().handle());
}
}  // namespace errors
}  // namespace node

#endif  // RIFTY_NODE_HOST_H_
