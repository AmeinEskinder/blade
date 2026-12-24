(module
  (type $t_i32_i32 (func (param i32 i32) (result i32)))
  (type $t_i64 (func (param i64) (result i64)))
  (type $t_f32 (func (param f32) (result f32)))
  (type $t_f64 (func (param f64) (result f64)))
  (type $t_multi (func (param i32 i32) (result i32 i32)))

  (import "env" "cb" (func $cb (param i32) (result i32)))
  (import "env" "multi" (func $multi (param i32) (result i32 i32)))
  (import "env" "boom" (func $boom))
  (import "env" "g_imp" (global $g_imp (mut i32)))
  (import "env" "g_const" (global $g_const i32))

  (memory (export "mem") 1 2000)
  (table $tbl (export "tbl") 4 16 funcref)
  (table $ext (export "ext") 4 16 externref)
  (global $g_exp (export "g_exp") (mut i32) (i32.const 10))
  (global $g_imm (export "g_imm") i32 (i32.const 77))

  (data (i32.const 0) "hello")
  (elem (i32.const 0) func $add $sub)

  (func $add (export "add") (type $t_i32_i32)
    local.get 0
    local.get 1
    i32.add)

  (func $sub (export "sub") (type $t_i32_i32)
    local.get 0
    local.get 1
    i32.sub)

  (func (export "i64_inc") (type $t_i64)
    local.get 0
    i64.const 1
    i64.add)

  (func (export "f32_id") (type $t_f32)
    local.get 0)

  (func (export "f64_id") (type $t_f64)
    local.get 0)

  (func (export "swap") (type $t_multi)
    local.get 1
    local.get 0)

  (func (export "call_cb") (param i32) (result i32)
    local.get 0
    call $cb)

  (func (export "call_multi") (param i32) (result i32 i32)
    local.get 0
    call $multi)

  (func (export "call_boom")
    call $boom)

  (func (export "call_table") (param i32 i32 i32) (result i32)
    local.get 1
    local.get 2
    local.get 0
    call_indirect (type $t_i32_i32))

  (func (export "bump_globals") (param i32) (result i32)
    global.get $g_imp
    local.get 0
    i32.add
    global.set $g_imp
    global.get $g_exp
    local.get 0
    i32.add
    global.set $g_exp
    global.get $g_imp
    global.get $g_exp
    i32.add
    global.get $g_const
    i32.add)

  (func (export "get_g_imp") (result i32)
    global.get $g_imp)

  (func (export "grow") (param i32) (result i32)
    local.get 0
    memory.grow)

  (func (export "mem_size") (result i32)
    memory.size)

  (func (export "store_i32") (param i32 i32)
    local.get 0
    local.get 1
    i32.store)

  (func (export "load_i32") (param i32) (result i32)
    local.get 0
    i32.load)

  (func (export "ext_roundtrip") (param externref) (result externref)
    local.get 0)

  (func (export "ext_is_null") (param externref) (result i32)
    local.get 0
    ref.is_null)

  (func (export "ext_null") (result externref)
    ref.null extern)

  (func (export "ext_tbl_set") (param i32 externref)
    local.get 0
    local.get 1
    table.set $ext)

  (func (export "ext_tbl_get") (param i32) (result externref)
    local.get 0
    table.get $ext)

  (func (export "trap_unreach")
    unreachable)

  (func (export "trap_div0") (param i32) (result i32)
    local.get 0
    i32.const 0
    i32.div_s)

  (func (export "fib") (param i32) (result i32)
    local.get 0
    i32.const 2
    i32.lt_s
    if (result i32)
      local.get 0
    else
      local.get 0
      i32.const 1
      i32.sub
      call $fib
      local.get 0
      i32.const 2
      i32.sub
      call $fib
      i32.add
    end)

  (func $fib (param i32) (result i32)
    local.get 0
    i32.const 2
    i32.lt_s
    if (result i32)
      local.get 0
    else
      local.get 0
      i32.const 1
      i32.sub
      call $fib
      local.get 0
      i32.const 2
      i32.sub
      call $fib
      i32.add
    end)

  (func (export "sum_mem") (param i32) (result i32)
    (local $i i32)
    (local $acc i32)
    (block $done
      (loop $loop
        local.get $i
        local.get 0
        i32.ge_u
        br_if $done
        local.get $acc
        local.get $i
        i32.load8_u
        i32.add
        local.set $acc
        local.get $i
        i32.const 1
        i32.add
        local.set $i
        br $loop))
    local.get $acc)

  (func (export "spin")
    (loop $l
      br $l))

  (func (export "recurse_js") (param i32) (result i32)
    local.get 0
    i32.const 1
    i32.add
    call $cb)

  (@custom "note" "blade-wasm")
)
