let seed=1337; export function resetSimRandom(){seed=1337;} export function simRandom(){seed=(seed*16807)%2147483647;return (seed-1)/2147483646;}
