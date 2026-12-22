import {createHash} from 'node:crypto';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function verifyBeamResult(conditions,result){
 const {lengthM:L,loadN:F,youngPa:E,densityKgM3:rho,maxStressPa,maxDeflectionM}=conditions;
 const {widthM:b,heightM:h}=result;
 if(![L,F,E,rho,b,h,maxStressPa,maxDeflectionM].every(x=>Number.isFinite(x)&&x>0))throw Error('GENESIS_VERIFIER_INPUT_INVALID');
 const expected={massKg:rho*L*b*h,stressPa:6*F*L/(b*h*h),deflectionM:4*F*L*L*L/(E*b*h*h*h)};
 const checks=Object.entries(expected).map(([metric,value])=>({metric,expected:value,observed:result[metric],matches:Number.isFinite(value)&&Number.isFinite(result[metric])&&Math.abs(value-result[metric])<=1e-10*Math.max(Math.abs(value),Number.MIN_VALUE)}));
 const expectedFeasible=expected.stressPa<=maxStressPa&&expected.deflectionM<=maxDeflectionM;
 const body={schema:'nyaninja/genesis-beam-check/v1',inputSha256:hash({conditions,result}),checks,expectedFeasible,passed:checks.every(c=>c.matches)&&expectedFeasible===result.feasible,method:'separate_closed_form_implementation',sharedPhysicalAssumptions:true,independentRuntime:false,physicalValidation:'not_run'};
 return {...body,verificationSha256:hash(body)};
}
