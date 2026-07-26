const API="/api";
async function req(path,options={}){const r=await fetch(API+path,{credentials:"include",headers:{"Content-Type":"application/json",...(options.headers||{})},...options});const body=await r.json().catch(()=>({}));if(!r.ok)throw new Error(body.error||`Request failed (${r.status})`);return body;}
export const apiLogin=(email,password)=>req("/auth/login",{method:"POST",body:JSON.stringify({email,password})});
export const apiLogout=()=>req("/auth/logout",{method:"POST"});
export const apiGetState=()=>req("/state");
export const apiSaveState=(data)=>req("/state",{method:"PUT",body:JSON.stringify(data)});
