// The host Node's src/crypto/*.cc compile against here instead of V8, libuv and node::Environment
// (ADR-0630). Every header those files include by quotes and that deps/ncrypto or
// src/crypto does not provide resolves to this one (generate-node-crypto.mjs writes the forwards).
// A `v8::Local` is an index into the JS side's handle table (node-crypto/host.ts); a call from JS
// owns the handles and byte copies made during it. Declares only what those files name: an
// unlisted V8 member is a compile error, not a silent stand-in.
#ifndef RIFTY_NODE_HOST_H_
#define RIFTY_NODE_HOST_H_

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
HOST(void, set_method, Handle target, const char* name, void* callback);
HOST(void, set_proto_method, Handle cls, const char* name, void* callback);
HOST(Handle, new_method, void* callback);
HOST(void, set_proto_getter, Handle cls, Handle name, Handle getter);
HOST(Handle, call, Handle fn, Handle self, const Handle*, size_t);
HOST(Handle, construct, Handle fn, const Handle*, size_t);
HOST(bool, instance_of, Handle value, Handle cls);
HOST(Handle, persist, Handle);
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
class MaybeLocal {
 public:
  MaybeLocal() = default;
  template <class S>
  MaybeLocal(Local<S> local) : local_(local) {}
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
  size_t Utf8LengthV2(Isolate*) const;
  size_t WriteUtf8V2(Isolate*, char* out, size_t capacity, int flags) const;
};
inline Local<Value> Undefined(Isolate*) { return Local<Value>(kUndefined); }
inline Local<Value> Null(Isolate*) { return Local<Value>(kNull); }
inline Local<Boolean> True(Isolate*) { return Local<Boolean>(kTrue); }
inline Local<Boolean> False(Isolate*) { return Local<Boolean>(kFalse); }

enum PropertyAttribute { None = 0, ReadOnly = 1, DontDelete = 4 };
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
};
class Function : public Object {
 public:
  MaybeLocal<Object> NewInstance(Local<Context>, int argc, Local<v8::Value>* argv) const {
    return Local<Object>(host_construct(h, reinterpret_cast<Handle*>(argv), argc));
  }
  MaybeLocal<v8::Value> Call(Local<Context>, Local<v8::Value> self, int argc,
                             Local<v8::Value>* argv) const {
    return Local<v8::Value>(host_call(h, self.handle(), reinterpret_cast<Handle*>(argv), argc));
  }
};

enum class BackingStoreInitializationMode { kZeroInitialized, kUninitialized };
enum class BackingStoreOnFailureMode { kReturnNull, kOutOfMemory };
class BackingStore {
 public:
  using Deleter = void (*)(void*, size_t, void*);
  BackingStore(void* data, size_t n, Deleter deleter) : data_(data), size_(n), deleter_(deleter) {}
  ~BackingStore() { deleter_(data_, size_, nullptr); }
  void* Data() const { return data_; }
  size_t ByteLength() const { return size_; }

 private:
  void* data_;
  size_t size_;
  Deleter deleter_;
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
                                                       BackingStore::Deleter deleter, void*) {
    return std::make_unique<BackingStore>(data, n, deleter);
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
class Signature {
 public:
  static Signature New(Isolate*, Local<FunctionTemplate>) { return {}; }
};
enum class ConstructorBehavior { kThrow };
enum class SideEffectType { kHasNoSideEffect };
/** `instances`: the class its accessors go on (on the prototype; Node reads them off the handle). */
class ObjectTemplate {
 public:
  explicit ObjectTemplate(Handle instances) : instances_(instances) {}
  ObjectTemplate* operator->() { return this; }
  void SetInternalFieldCount(int) {}
  void SetAccessorProperty(Local<Name> name, Local<FunctionTemplate> getter,
                           Local<FunctionTemplate>, PropertyAttribute);

 private:
  Handle instances_;
};
class FunctionTemplate : public Data {
 public:
  static Local<FunctionTemplate> New(Isolate*, FunctionCallback fn, Local<Value>, Signature, int,
                                     ConstructorBehavior, SideEffectType) {
    return Local<FunctionTemplate>(host_new_method(reinterpret_cast<void*>(fn)));
  }
  ObjectTemplate InstanceTemplate() const { return ObjectTemplate(h); }
  void Inherit(Local<FunctionTemplate>) {}
  MaybeLocal<Function> GetFunction(Local<Context>) const { return Local<Function>(h); }
  bool HasInstance(Local<Value> value) const { return host_instance_of(value.handle(), h); }
};

inline void ObjectTemplate::SetAccessorProperty(Local<Name> name, Local<FunctionTemplate> getter,
                                                Local<FunctionTemplate>, PropertyAttribute) {
  host_set_proto_getter(instances_, name.handle(), getter.handle());
}

class TryCatch {
 public:
  explicit TryCatch(Isolate*) {}
  bool HasCaught() const { return host_has_caught(); }
  bool CanContinue() const { return true; }
  bool HasTerminated() const { return false; }
  void ReThrow() {}
  Local<Value> Exception() const;
};

inline void Isolate::ThrowException(auto error) { host_throw_error(error.handle()); }
inline auto Isolate::GetCurrentContext() { return Local<Context>(); }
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
  void TrackFieldWithSize(const char*, size_t) {}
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
};
inline Options options;
inline Options* cli_options = &options;
inline Mutex cli_options_mutex;
}  // namespace per_process
typedef int uv_once_t;
#define UV_ONCE_INIT 0
inline void uv_once(uv_once_t* guard, void (*init)()) {
  if (!(*guard)++) init();
}

class Realm {
 public:
  v8::Isolate* isolate() const { return nullptr; }
};
using EVPMDPointer = DeleteFnPtr<EVP_MD, EVP_MD_free>;
#define PER_REALM_VALUES(V)                                                                     \
  V(crypto_key_object_handle_constructor, v8::FunctionTemplate)                                 \
  V(crypto_key_object_private_constructor, v8::Function)                                        \
  V(crypto_key_object_public_constructor, v8::Function)                                         \
  V(crypto_key_object_secret_constructor, v8::Function)
#include "env_properties.h"
class Environment {
 public:
  static Environment* GetCurrent(v8::Isolate*) { return &current; }
  static Environment* GetCurrent(v8::Local<v8::Context>) { return &current; }
  static Environment* GetCurrent(const v8::FunctionCallbackInfo<v8::Value>&) { return &current; }
  v8::Isolate* isolate() const { return nullptr; }
  v8::Local<v8::Context> context() const { return {}; }
  Environment* principal_realm() { return this; }
  void PrintSyncTrace() const {}
  bool owns_process_state() const { return true; }
  /** True once: Node's per-process latch. */
  bool EmitProcessEnvWarning() { return std::exchange(emit_env_warning_, false); }
  /** Read only to deserialize a posted KeyObject, which the host never does. */
  v8::Local<v8::Function> builtin_module_require() const { return {}; }
  PermissionStub* permission() { static PermissionStub none; return &none; }
#define V(name, text) \
  v8::Local<v8::String> name() const { return OneByteString(nullptr, text); }
  PER_ISOLATE_STRING_PROPERTIES(V)
#undef V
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
  bool emit_env_warning_ = true;
  static Environment current;
};
inline v8::Maybe<bool> ProcessEmitDeprecationWarning(Environment*, const char* message,
                                                     const char* code) {
  host_deprecate(message, code);
  return v8::Just(true);
}
using IsolateData = Environment;

class BaseObject;
/** The wrapper owns the native half, so a pointer to it owns nothing. */
template <class T>
class BaseObjectPtr {
 public:
  BaseObjectPtr() = default;
  explicit BaseObjectPtr(T* object) : object_(object) {}
  T* get() const { return object_; }

 private:
  T* object_ = nullptr;
};
namespace worker {
class TransferData : public MemoryRetainer {
 public:
  virtual BaseObjectPtr<BaseObject> Deserialize(Environment*, v8::Local<v8::Context>,
                                                std::unique_ptr<TransferData>) = 0;
};
}  // namespace worker
class BaseObject : public MemoryRetainer {
 public:
  static constexpr int kInternalFieldCount = 2;
  enum class TransferMode { kDisallowCloneAndTransfer = 0, kCloneable = 2 };
  BaseObject(Environment* env, v8::Local<v8::Object> object) : env_(env) {
    host_wrap(object.handle(), this);
  }
  ~BaseObject() override {
    host_unwrap(this);
    HostFreeCopies(this);
  }
  Environment* env() const { return env_; }
  v8::Local<v8::Object> object() const {
    return v8::Local<v8::Object>(host_wrapper(const_cast<BaseObject*>(this)));
  }
  /** Every wrapper is weak: the host's FinalizationRegistry deletes the native half. */
  void MakeWeak() {}
  virtual TransferMode GetTransferMode() const { return TransferMode::kDisallowCloneAndTransfer; }
  virtual std::unique_ptr<worker::TransferData> CloneForMessaging() const { return {}; }
  template <class T>
  static T* Unwrap(v8::Local<v8::Value> value) {
    return static_cast<T*>(static_cast<BaseObject*>(host_native(value.handle())));
  }

 private:
  Environment* env_;
};
#define ASSIGN_OR_RETURN_UNWRAP(ptr, value, ...)                                             \
  do {                                                                                       \
    *(ptr) = node::BaseObject::Unwrap<std::remove_reference_t<decltype(**(ptr))>>(value);    \
    if (*(ptr) == nullptr) return __VA_ARGS__;                                               \
  } while (0)

#define NODE_ASYNC_PROVIDER_TYPES(V)                                                            \
  V(PROVIDER_CIPHERREQUEST) V(PROVIDER_DERIVEBITSREQUEST) V(PROVIDER_HASHREQUEST)               \
  V(PROVIDER_KEYEXPORTREQUEST) V(PROVIDER_KEYGENREQUEST) V(PROVIDER_KEYPAIRGENREQUEST)          \
  V(PROVIDER_PBKDF2REQUEST) V(PROVIDER_SCRYPTREQUEST) V(PROVIDER_SIGNREQUEST)
class AsyncWrap : public BaseObject {
 public:
#define V(name) name,
  enum ProviderType { NODE_ASYNC_PROVIDER_TYPES(V) };
#undef V
  AsyncWrap(Environment* env, v8::Local<v8::Object> object, ProviderType) : BaseObject(env, object) {}
  static v8::Local<v8::FunctionTemplate> GetConstructorTemplate(Environment*) { return {}; }
  virtual bool IsNotIndicativeOfMemoryLeakAtExit() const { return false; }
  void MakeCallback(v8::Local<v8::String> name, int argc, v8::Local<v8::Value>* argv) {
    const Handle self = object().handle();
    host_call(host_get(self, name.handle()), self, reinterpret_cast<Handle*>(argv), argc);
  }
};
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
                                   v8::Local<v8::FunctionTemplate> cls) {
  target->Set(context, name, cls->GetFunction(context).ToLocalChecked()).Check();
}
inline void SetConstructorFunction(v8::Local<v8::Context> context, v8::Local<v8::Object> target,
                                   const char* name, v8::Local<v8::FunctionTemplate> cls) {
  SetConstructorFunction(context, target, OneByteString(nullptr, name), cls);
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
}  // namespace node

#endif  // RIFTY_NODE_HOST_H_
