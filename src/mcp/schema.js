const tools = require('./tools.json');
const byName = new Map(tools.map(t => [t.name, t]));
function validate(value, schema, path) {
  if (schema.const !== undefined && value !== schema.const) throw Error(path + ': confirmation required');
  if (schema.enum && !schema.enum.includes(value)) throw Error(path + ': invalid option');
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(path + ': expected object');
    for (const key of schema.required || []) if (!Object.prototype.hasOwnProperty.call(value,key)) throw Error(path + ': missing ' + key);
    for (const key of Object.keys(value)) {
      if (!Object.prototype.hasOwnProperty.call(schema.properties,key)) throw Error(path + ': unknown field ' + key);
      validate(value[key],schema.properties[key],path+'.'+key);
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < (schema.minItems || 0) || value.length > schema.maxItems) throw Error(path + ': invalid array length');
    if (schema.uniqueItems && new Set(value).size !== value.length) throw Error(path + ': duplicate entries');
    value.forEach((v,i)=>validate(v,schema.items,path+'['+i+']'));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string' || value.length < (schema.minLength || 0) || value.length > schema.maxLength || (schema.minLength && !value.trim())) throw Error(path + ': invalid text');
  } else if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') throw Error(path + ': expected boolean');
  } else if (schema.type === 'number' || schema.type === 'integer') {
    if (!Number.isFinite(value) || (schema.type === 'integer' && !Number.isSafeInteger(value)) || value < schema.minimum || value > schema.maximum) throw Error(path + ': number out of range');
  } else throw Error('Unsupported schema');
}
function validateTool(name,args) {
  const tool = byName.get(name);
  if (!tool) throw Error('Unknown Openfy tool');
  validate(args,tool.inputSchema,'arguments');
  return tool;
}
module.exports = { tools, validateTool };
