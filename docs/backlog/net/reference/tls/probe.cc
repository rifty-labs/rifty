// Study for ADR-0739 (build.mjs): one TLS connection over memory BIOs, no V8. EXPORT is node-host.cc's.
#include <openssl/ssl.h>
#include <openssl/err.h>
#include <openssl/x509v3.h>
#include <openssl/pem.h>
#include <cstring>
#include <cstdlib>
struct Conn { SSL* ssl; BIO* in; BIO* out; };
static unsigned char alpn_[256]; static unsigned alpn_len_ = 0;
static int select_alpn(SSL*, const unsigned char** out, unsigned char* len, const unsigned char* in, unsigned inlen, void*) {
  return SSL_select_next_proto(const_cast<unsigned char**>(out), len, alpn_, alpn_len_, in, inlen) == OPENSSL_NPN_NEGOTIATED ? SSL_TLSEXT_ERR_OK : SSL_TLSEXT_ERR_ALERT_FATAL;
}
EXPORT(t_malloc) void* t_malloc(size_t n) { return malloc(n); }
EXPORT(t_free) void t_free(void* p) { free(p); }
EXPORT(t_ctx) SSL_CTX* t_ctx(const char* key, const char* cert, const char* ca) {
  SSL_CTX* ctx = SSL_CTX_new(TLS_method());
  if (!ctx) return nullptr;
  SSL_CTX_set_min_proto_version(ctx, TLS1_2_VERSION);
  if (cert) { BIO* b = BIO_new_mem_buf(cert, -1); X509* x = PEM_read_bio_X509(b, nullptr, nullptr, nullptr); if (!x || SSL_CTX_use_certificate(ctx, x) != 1) return nullptr; BIO_free(b); X509_free(x); }
  if (key) { BIO* b = BIO_new_mem_buf(key, -1); EVP_PKEY* k = PEM_read_bio_PrivateKey(b, nullptr, nullptr, nullptr); if (!k || SSL_CTX_use_PrivateKey(ctx, k) != 1) return nullptr; BIO_free(b); EVP_PKEY_free(k); }
  if (ca) { BIO* b = BIO_new_mem_buf(ca, -1); X509* x = PEM_read_bio_X509(b, nullptr, nullptr, nullptr); X509_STORE_add_cert(SSL_CTX_get_cert_store(ctx), x); BIO_free(b); X509_free(x); }
  return ctx;
}
EXPORT(t_conn) Conn* t_conn(SSL_CTX* ctx, int server, const char* host, const unsigned char* alpn, unsigned alpn_len) {
  Conn* c = new Conn{SSL_new(ctx), BIO_new(BIO_s_mem()), BIO_new(BIO_s_mem())};
  SSL_set_bio(c->ssl, c->in, c->out);
  SSL_set_verify(c->ssl, SSL_VERIFY_NONE, [](int, X509_STORE_CTX*) { return 1; });
  if (server) { memcpy(alpn_, alpn, alpn_len); alpn_len_ = alpn_len; if (alpn_len) SSL_CTX_set_alpn_select_cb(ctx, select_alpn, nullptr); SSL_set_accept_state(c->ssl); }
  else { if (host) SSL_set_tlsext_host_name(c->ssl, host); if (alpn_len) SSL_set_alpn_protos(c->ssl, alpn, alpn_len); SSL_set_connect_state(c->ssl); }
  return c;
}
EXPORT(t_feed) int t_feed(Conn* c, const void* p, int n) { return BIO_write(c->in, p, n); }
EXPORT(t_drain) int t_drain(Conn* c, void* p, int n) { return BIO_read(c->out, p, n); }
EXPORT(t_hs) int t_hs(Conn* c) { ERR_clear_error(); int r = SSL_do_handshake(c->ssl); return r == 1 ? 0 : SSL_get_error(c->ssl, r); }
EXPORT(t_read) int t_read(Conn* c, void* p, int n) { ERR_clear_error(); int r = SSL_read(c->ssl, p, n); return r > 0 ? r : -SSL_get_error(c->ssl, r); }
EXPORT(t_write) int t_write(Conn* c, const void* p, int n) { ERR_clear_error(); int r = SSL_write(c->ssl, p, n); return r > 0 ? r : -SSL_get_error(c->ssl, r); }
EXPORT(t_shutdown) int t_shutdown(Conn* c) { return SSL_shutdown(c->ssl); }
EXPORT(t_verify) long t_verify(Conn* c) { return SSL_get_verify_result(c->ssl); }
EXPORT(t_info) int t_info(Conn* c, char* out, int n) {
  const unsigned char* a; unsigned al; SSL_get0_alpn_selected(c->ssl, &a, &al); X509* x = SSL_get0_peer_certificate(c->ssl); char cn[256] = ""; if (x) X509_NAME_oneline(X509_get_subject_name(x), cn, 256);
  return snprintf(out, n, "%s|%s|%.*s|%s|%s|%s", SSL_get_version(c->ssl), SSL_get_cipher_name(c->ssl), al, a, cn, SSL_get_servername(c->ssl, TLSEXT_NAMETYPE_host_name) ?: "", X509_verify_cert_error_string(SSL_get_verify_result(c->ssl)));
}
EXPORT(t_error) int t_error(char* out, int n) { ERR_error_string_n(ERR_get_error(), out, n); return strlen(out); }
EXPORT(t_free_conn) void t_free_conn(Conn* c) { SSL_free(c->ssl); delete c; }
