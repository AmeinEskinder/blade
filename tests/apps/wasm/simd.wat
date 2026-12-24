(module
  (global (export "g_imm") v128 (v128.const i32x4 10 20 30 40))
  (global (export "g_mut") (mut v128) (v128.const i32x4 1 2 3 4))
  (global (export "g_after") (mut i32) (i32.const 99))
  (func (export "bump") (result i32)
    (global.set 1
      (i32x4.add (global.get 1) (v128.const i32x4 10 100 1000 10000)))
    (i32x4.extract_lane 3 (global.get 1)))
  (func (export "lane") (param i32) (result i32)
    (if (result i32) (i32.eq (local.get 0) (i32.const 0))
      (then (i32x4.extract_lane 0 (global.get 1)))
      (else
        (if (result i32) (i32.eq (local.get 0) (i32.const 1))
          (then (i32x4.extract_lane 1 (global.get 1)))
          (else
            (if (result i32) (i32.eq (local.get 0) (i32.const 2))
              (then (i32x4.extract_lane 2 (global.get 1)))
              (else (i32x4.extract_lane 3 (global.get 1)))))))))
  (func (export "after") (result i32) (global.get 2))
  (func (export "take_v128") (param v128) (result i32) (i32.const 1))
  (func (export "ret_v128") (result v128) (global.get 0))
)
