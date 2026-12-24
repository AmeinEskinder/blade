(module
  (import "e" "f" (func $f (param v128) (result i32)))
  (import "e" "g" (global $g (mut v128)))
  (func (export "call_f") (result i32)
    (call $f (global.get $g)))
  (func (export "lane3") (result i32)
    (i32x4.extract_lane 3 (global.get $g)))
)
