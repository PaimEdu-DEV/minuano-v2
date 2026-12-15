// Scene-local geometry/controllers publish through the host adapter.
export const ctx = { tags: { register(){} }, bus: { emit(){}, on(){} }, sensors: { set(){} }, state: { state: 'RUNNING', autoMotionAllowed: true, manualMotionAllowed: false, log(){}, fault(){} } };
