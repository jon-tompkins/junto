const G=require('graphology');const louvain=require('graphology-communities-louvain');const fs=require('fs');
const d=JSON.parse(fs.readFileSync('graph.json'));const g=new G({type:'undirected'});
d.nodes.forEach(n=>g.addNode(n.id));
d.links.forEach(l=>{const w=l.kind==='direct'?Math.log1p(l.w):l.w*6; if(g.hasEdge(l.s,l.t)) g.updateEdgeAttribute(l.s,l.t,'weight',x=>x+w); else g.addEdge(l.s,l.t,{weight:w});});
const c=louvain(g,{resolution:+(process.env.RES||1.1),rng:(()=>{let s=7;return()=>(s=(s*16807)%2147483647)/2147483647})()});
d.nodes.forEach(n=>n.c=c[n.id]);fs.writeFileSync('graph.json',JSON.stringify(d));
const by={};d.nodes.forEach(n=>(by[n.c]??=[]).push(n));
for(const [k,ns] of Object.entries(by)){const tk={};ns.forEach(n=>(n.top||[]).forEach(t=>tk[t]=(tk[t]||0)+1));
console.log('C'+k, ns.length, 'right:',ns.filter(n=>n.tier==='right').map(n=>n.id).join(','),'| prom:',ns.filter(n=>n.tier==='promising').map(n=>n.id).join(','),'| tickers:',Object.entries(tk).sort((a,b)=>b[1]-a[1]).slice(0,8).map(x=>x[0]).join(' '),'| cands:',ns.filter(n=>n.kind==='candidate').map(n=>n.id).slice(0,8).join(','));}
