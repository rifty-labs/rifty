// The llhttp settings of Node's src/node_http_parser.cc: every callback it sets, handed to the host
// (runtime-js `node-http-parser/binding.ts`). Built with deps/llhttp by generate-node-http-parser.mjs.
#include <stdlib.h>
#include "llhttp.h"

#define EXPORT(name) __attribute__((export_name(#name))) name

__attribute__((import_module("host"), import_name("on"))) int host_on(
    llhttp_t* parser, int event, const char* at, size_t length);

#define SIGNAL(event, name) \
  static int name(llhttp_t* parser) { return host_on(parser, event, 0, 0); }
#define SPAN(event, name) \
  static int name(llhttp_t* parser, const char* at, size_t length) { \
    return host_on(parser, event, at, length); \
  }
// The numbers are `binding.ts`'s `Event`.
SIGNAL(0, on_message_begin)
SPAN(1, on_url)
SPAN(2, on_status)
SPAN(3, on_header_field)
SPAN(4, on_header_value)
SIGNAL(5, on_headers_complete)
SPAN(6, on_body)
SIGNAL(7, on_message_complete)
SPAN(8, on_chunk_extension)
SIGNAL(9, on_chunk_header)
SIGNAL(10, on_chunk_complete)

static const llhttp_settings_t settings = {
    .on_message_begin = on_message_begin,
    .on_url = on_url,
    .on_status = on_status,
    .on_header_field = on_header_field,
    .on_header_value = on_header_value,
    .on_chunk_extension_name = on_chunk_extension,
    .on_chunk_extension_value = on_chunk_extension,
    .on_headers_complete = on_headers_complete,
    .on_body = on_body,
    .on_message_complete = on_message_complete,
    .on_chunk_header = on_chunk_header,
    .on_chunk_complete = on_chunk_complete,
};

llhttp_t* EXPORT(parser_new)(void) { return calloc(1, sizeof(llhttp_t)); }

// Parser::Init; `lenient` is its kLenient* flags.
void EXPORT(parser_init)(llhttp_t* parser, int type, int lenient) {
  static void (*const set[])(llhttp_t*, int) = {
      llhttp_set_lenient_headers,
      llhttp_set_lenient_chunked_length,
      llhttp_set_lenient_keep_alive,
      llhttp_set_lenient_transfer_encoding,
      llhttp_set_lenient_version,
      llhttp_set_lenient_data_after_close,
      llhttp_set_lenient_optional_lf_after_cr,
      llhttp_set_lenient_optional_crlf_after_chunk,
      llhttp_set_lenient_optional_cr_before_lf,
      llhttp_set_lenient_spaces_after_chunk_size,
  };
  llhttp_init(parser, type, &settings);
  for (int bit = 0; bit < 10; bit++)
    if (lenient & (1 << bit)) set[bit](parser, 1);
}

const char* EXPORT(errno_name)(int error) { return llhttp_errno_name(error); }
const char* EXPORT(method_name)(int method) { return llhttp_method_name(method); }
