// The exports the JS side calls, and the parts of node-host.h that need the whole of it.
#include "crypto/crypto_cipher.h"
#include "crypto/crypto_common.h"
#include "crypto/crypto_dh.h"
#include "crypto/crypto_dsa.h"
#include "crypto/crypto_ec.h"
#include "crypto/crypto_hash.h"
#include "crypto/crypto_hkdf.h"
#include "crypto/crypto_hmac.h"
#include "crypto/crypto_keygen.h"
#include "crypto/crypto_keys.h"
#include "crypto/crypto_pbkdf2.h"
#include "crypto/crypto_rsa.h"
#include "crypto/crypto_scrypt.h"
#include "crypto/crypto_sig.h"
#include "crypto/crypto_timing.h"
#include "crypto/crypto_util.h"

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

namespace {
using Copies = std::vector<void*>;
/** Those of the call in progress; a nested call (Node's C++ constructing a wrapper) has its own. */
Copies copies;
std::unordered_map<void*, Copies> owned;
void FreeAll(const Copies& list) {
  for (void* copy : list) free(copy);
}
}  // namespace

void* HostCallCopy(Handle bytes) {
  const size_t size = host_byte_length(bytes);
  void* copy = malloc(size ? size : 1);
  CHECK_NOT_NULL(copy);
  host_read_bytes(bytes, static_cast<char*>(copy));
  copies.push_back(copy);
  return copy;
}
void HostFreeCopies(void* owner) {
  if (auto node = owned.extract(owner)) FreeAll(node.mapped());
}

namespace v8 {
size_t String::Utf8LengthV2(Isolate*) const { return host_decode(h, node::UTF8); }
size_t String::WriteUtf8V2(Isolate*, char* out, size_t capacity, int flags) const {
  const size_t size = host_decode(h, node::UTF8);
  CHECK_LE(size + (flags & WriteFlags::kNullTerminate), capacity);
  host_take(out);
  if (flags & WriteFlags::kNullTerminate) out[size] = '\0';
  return size;
}
Local<Value> TryCatch::Exception() const { return Local<Value>(host_caught()); }
}  // namespace v8

namespace node {
Environment Environment::current;
errors::TryCatchScope::~TryCatchScope() = default;

// src/util.cc, src/api/encoding.cc
Utf8Value::Utf8Value(v8::Isolate*, v8::Local<v8::Value> value) {
  const Handle text = host_to_string(value.handle());
  text_.resize(host_decode(text, UTF8));
  host_take(text_.data());
}
encoding ParseEncoding(v8::Isolate* isolate, v8::Local<v8::Value> name, encoding fallback) {
  if (!name->IsString()) return fallback;
  const Utf8Value text(isolate, name);
  static constexpr std::pair<const char*, encoding> kNames[] = {
      {"utf8", UTF8},     {"utf-8", UTF8},      {"ucs2", UCS2},     {"ucs-2", UCS2},
      {"utf16le", UCS2},  {"utf-16le", UCS2},   {"latin1", LATIN1}, {"binary", BINARY},
      {"buffer", BUFFER}, {"base64", BASE64},   {"ascii", ASCII},   {"base64url", BASE64URL},
      {"hex", HEX},
  };
  for (const auto& [known, value] : kNames)
    if (StringEqualNoCase(*text, known)) return value;
  return fallback;
}
v8::MaybeLocal<v8::Value> ToV8Value(v8::Local<v8::Context>, const std::vector<std::string>& items,
                                    v8::Isolate*) {
  std::vector<Handle> handles;
  for (const auto& item : items) handles.push_back(host_from_utf8(item.data(), item.size()));
  return v8::Local<v8::Value>(host_new_array(handles.data(), handles.size()));
}

namespace crypto {
// src/crypto/crypto_common.cc, whose other functions read certificates and TLS sessions.
v8::MaybeLocal<v8::Object> ECPointToBuffer(Environment* env, const EC_GROUP* group,
                                           const EC_POINT* point, point_conversion_form_t form) {
  size_t len = EC_POINT_point2oct(group, point, form, nullptr, 0, nullptr);
  if (len == 0) {
    THROW_ERR_CRYPTO_OPERATION_FAILED(env, "Failed to get public key length");
    return {};
  }
  std::string bytes(len, '\0');
  len = EC_POINT_point2oct(group, point, form, reinterpret_cast<unsigned char*>(bytes.data()), len,
                           nullptr);
  if (len == 0) {
    THROW_ERR_CRYPTO_OPERATION_FAILED(env, "Failed to get public key");
    return {};
  }
  return Buffer::Copy(env, bytes.data(), len);
}
}  // namespace crypto
}  // namespace node

// No TLS in this module: `getSSLCiphers` and `getOpenSSLSecLevelCrypto`, which no landed member
// calls, find no SSL_CTX and throw.
extern "C" {
const SSL_METHOD* TLS_method() { return nullptr; }
SSL_CTX* SSL_CTX_new(const SSL_METHOD*) { return nullptr; }
void SSL_CTX_free(SSL_CTX*) {}
SSL* SSL_new(SSL_CTX*) { return nullptr; }
void SSL_free(SSL*) {}
int SSL_get_security_level(const SSL*) { return 0; }
STACK_OF(SSL_CIPHER) * SSL_get_ciphers(const SSL*) { return nullptr; }
const char* SSL_CIPHER_get_name(const SSL_CIPHER*) { return nullptr; }
}

/** One call of a bound function: `args` as FunctionCallbackInfo lays them out. */
EXPORT(invoke) Handle Invoke(v8::FunctionCallback callback, Handle args, int length, bool construct) {
  Copies outer = std::exchange(copies, {});
  Handle result = kUndefined;
  callback(v8::FunctionCallbackInfo<v8::Value>(args, length, construct, &result));
  void* native = construct && !copies.empty() ? host_native(args - 1) : nullptr;
  if (native != nullptr) owned[native] = std::move(copies);
  else FreeAll(copies);
  copies = std::move(outer);
  return result;
}
/** One scheduled job, start to callback. */
EXPORT(run_work) void RunWork(node::ThreadPoolWork* work) {
  work->DoThreadPoolWork();
  work->AfterThreadPoolWork(0);
}
/** The wrapper is gone. */
EXPORT(release) void Release(node::BaseObject* object) { delete object; }

/** `internalBinding('crypto')`: src/node_crypto.cc's CRYPTO_NAMESPACE_LIST less TLS, X.509, random. */
EXPORT(initialize) void Initialize(Handle target_handle) {
  auto* env = node::Environment::GetCurrent(static_cast<v8::Isolate*>(nullptr));
  const v8::Local<v8::Object> target(target_handle);
  using namespace node::crypto;
  CipherBase::Initialize(env, target);
  DiffieHellman::Initialize(env, target);
  DSAAlg::Initialize(env, target);
  ECDH::Initialize(env, target);
  Hash::Initialize(env, target);
  HKDFJob::Initialize(env, target);
  Hmac::Initialize(env, target);
  Keygen::Initialize(env, target);
  Keys::Initialize(env, target);
  NativeKeyObject::Initialize(env, target);
  PBKDF2Job::Initialize(env, target);
  RSAAlg::Initialize(env, target);
  ScryptJob::Initialize(env, target);
  Sign::Initialize(env, target);
  Timing::Initialize(env, target);
  Util::Initialize(env, target);
  Verify::Initialize(env, target);
}
