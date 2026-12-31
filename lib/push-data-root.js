const path=require('node:path');
const os=require('node:os');
// Transport only: never relocate an existing user's portfolio or favorites.
function pushDataRoot(env=process.env){
  const override=String(env.STOCK_ASSISTANT_DATA_ROOT || '').trim();
  if(override){
    if(!path.isAbsolute(override)) throw Error('STOCK_ASSISTANT_DATA_ROOT must be absolute');
    return path.resolve(override);
  }
  return path.join(env.APPDATA || path.join(os.homedir(),'.config'),'stock-assistant-shared');
}
module.exports={pushDataRoot};
