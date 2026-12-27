(module
  (import "wasi_snapshot_preview1" "path_open"
    (func $open (param i32 i32 i32 i32 i32 i64 i64 i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "fd_read"
    (func $read (param i32 i32 i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "proc_exit" (func $exit (param i32)))
  (memory (export "memory") 1)
  (data (i32.const 8) "out.bin")
  (data (i32.const 16) "\20\00\00\00\01\00\00\00")
  (func $openAt (param $out i32)
    (if (call $open (i32.const 3) (i32.const 0) (i32.const 8) (i32.const 7)
        (i32.const 0) (i64.const 2) (i64.const 0) (i32.const 0) (local.get $out))
      (then unreachable)))
  ;; Leave both descriptors open. Byte 0 selects return, 1 proc_exit, 2 trap.
  (func (export "_start")
    (call $openAt (i32.const 0))
    (call $openAt (i32.const 4))
    (if (call $read (i32.load (i32.const 0)) (i32.const 16) (i32.const 1) (i32.const 24))
      (then unreachable))
    (if (i32.eq (i32.load8_u (i32.const 32)) (i32.const 1)) (then (call $exit (i32.const 7))))
    (if (i32.eq (i32.load8_u (i32.const 32)) (i32.const 2)) (then unreachable))))
