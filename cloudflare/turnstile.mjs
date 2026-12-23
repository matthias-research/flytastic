// Check the token at the trusted endpoint, including its intended site and use.
export async function verifyTurnstile(env,token,ip){
  if(!env.TURNSTILE_SECRET||!env.TURNSTILE_SITE_KEY||!env.PUBLIC_ORIGIN)
    throw Object.assign(Error('Die Sicherheitsprüfung ist noch nicht eingerichtet.'),{status:503});
  if(!token||token.length>2048)return false;
  try{
    const response=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({secret:env.TURNSTILE_SECRET,response:token,remoteip:ip}),
      signal:AbortSignal.timeout(10000),
    });
    if(!response.ok)throw Error();
    const result=await response.json();
    return result.success===true&&result.action==='house_save'&&result.hostname===new URL(env.PUBLIC_ORIGIN).hostname;
  }catch{
    throw Object.assign(Error('Sicherheitsprüfung nicht erreichbar. Bitte erneut versuchen.'),{status:503});
  }
}
