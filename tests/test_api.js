// Mocks the model API to verify the tool loop, grounding and proposal flow end to end
process.env.ANTHROPIC_API_KEY='test';
const chat=require('../api/chat.js');
let step=0;
global.fetch=async(url,opt)=>{
  const b=JSON.parse(opt.body); step++;
  if(step===1) return {ok:true,json:async()=>({content:[{type:'tool_use',id:'t1',name:'get_campaigns',input:{campaign_id:'SC01'}},{type:'tool_use',id:'t2',name:'calculate',input:{expression:'224/370*100'}}]})};
  if(step===2){const last=b.messages[b.messages.length-1].content; if(!last[0].content.includes('Brand Discovery Email')||!last[1].content.includes('60.540541')) throw new Error('tool results missing'); return {ok:true,json:async()=>({content:[{type:'tool_use',id:'t3',name:'propose_task',input:{title:'Rework email',owner:'Kabir Shah',campaign_id:'SC01'}}]})};}
  return {ok:true,json:async()=>({content:[{type:'text',text:'Email took 60.5% of attempts with 0 confirmed. Task drafted.'}]})};
};
const res={headers:{},setHeader(){},status(c){this.code=c;return this},end(s){this.out=JSON.parse(s);}};
chat({method:'POST',headers:{},body:{messages:[{role:'user',content:'why is email failing'}],asOf:'2025-04-20',overlay:{}}},res).then(()=>{
  const o=res.out; if(!o.reply||o.proposals.length!==1||o.trace.length!==3) throw new Error(JSON.stringify(o)); console.log('api ok',o.trace.map(t=>t.tool).join(','),o.proposals[0].title);
  delete process.env.ANTHROPIC_API_KEY; return chat({method:'POST',headers:{},body:{}},res).then(()=>console.log('no key ->',JSON.stringify(res.out)));
});
