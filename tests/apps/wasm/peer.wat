(module
  (type $t_i32_i32 (func (param i32 i32) (result i32)))
  (type $t_bad (func (param i32) (result i32)))
  (import "env" "fn_wasm" (func $fn_wasm (param i32 i32) (result i32)))
  (import "env" "tbl" (table $tbl 4 16 funcref))

  (func (export "call_wasm_imp") (param i32 i32) (result i32)
    local.get 0
    local.get 1
    call $fn_wasm)

  (func (export "call_foreign") (param i32 i32 i32) (result i32)
    local.get 1
    local.get 2
    local.get 0
    call_indirect (type $t_i32_i32))

  (func (export "call_foreign_bad") (param i32 i32) (result i32)
    local.get 1
    local.get 0
    call_indirect (type $t_bad))

  (func $mul (export "mul") (type $t_i32_i32)
    local.get 0
    local.get 1
    i32.mul)

  (elem (i32.const 2) func $mul)
)
