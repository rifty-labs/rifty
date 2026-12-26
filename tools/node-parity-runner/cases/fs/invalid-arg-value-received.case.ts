import type { ParityCase } from '../../src/types.ts';

/**
 * `ERR_INVALID_ARG_VALUE`'s "Received": `util.inspect` of the value, cut at 128 characters.
 */
export default {
  code: `const fs=require('fs');
for(const v of ['x',1,-0,{a:1},[1],Symbol('s'),function named(){},12345678901234567890n,'a'.repeat(100),"it's",new Map([[1,2]]),{a:{b:1}},true,Symbol('s'.repeat(150)),()=>1,'b'.repeat(200),{a:{b:{c:{d:1}}}},{long:'x'.repeat(50),other:'y'.repeat(50)},{__proto__:null},class A{},new Date(NaN)])
 try{fs.symlinkSync('a','b',v);}catch(e){console.log(e.code,e.message);}`,
} satisfies ParityCase;
