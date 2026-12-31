function slug(s){return String(s||"app").toLowerCase().replace(/[^a-z0-9-]+/g,"-").replace(/^-+|-+$/g,"").slice(0,50)||"app";}
const ex = s => `\u0024{{ ${s} }}`;
function buildTemplate(m,dir,files){
 const code=slug(m.code||dir), warnings=[], blockers=[], docs=[];
 const app=ex("defaults.app_name"), host=ex("defaults.app_host");
 const defaults={app_name:{type:"string",value:`${code}-${ex("random(6)")}`},app_host:{type:"string",value:`${code}-${ex("random(8)")}`}},
       inputs={}, params={}, secrets={}, secretKeys=new Set((m.env_vars?.generated||[]).map(String));
 for(const p of (m.parameters||[])){
  const k=String(p.key||""); if(!k)continue;
  const pn=slug(k).replace(/-/g,"_"); params[k]=pn;
  if(secretKeys.has(k)){defaults[pn]={type:"string",value:ex("random(32)")};continue;}
  const t=String(p.type||"string").toLowerCase();
  const type=["boolean","number","choice"].includes(t)?t:t==="select"?"choice":"string";
  inputs[pn]={description:String(p.description||p.label||k),type,required:!!p.required};
  if(p.default!==undefined)inputs[pn].default=String(p.default);
  if((t==="choice"||t==="select")&&p.options)inputs[pn].options=p.options.map(String);
  if(t==="secret")secretKeys.add(k);
 }
 for(const k of (m.env_vars?.generated||[])){
  const pn=params[k]||slug(k).replace(/-/g,"_");
  if(!defaults[pn])defaults[pn]={type:"string",value:ex("random(32)")};
  secretKeys.add(String(k));
 }
 for(const k of (m.env_vars?.configurable||[])){
  if(secretKeys.has(k))continue;
  const pn=params[k]||slug(k).replace(/-/g,"_");
  if(!params[k]){inputs[pn]={description:`Configuration ${k}`,type:"string",required:false};params[k]=pn;}
 }
 const valFor=k=>inputs[params[k]||slug(k).replace(/-/g,"_")]?ex(`inputs.${params[k]||slug(k).replace(/-/g,"_")}`):defaults[params[k]||slug(k).replace(/-/g,"_")]?ex(`defaults.${params[k]||slug(k).replace(/-/g,"_")}`):"";
 for(const k of secretKeys){
  const pn=params[k]||slug(k).replace(/-/g,"_");
  if(!defaults[pn]&&!inputs[pn])inputs[pn]={description:`Secret ${k}`,type:"string",required:true};
  secrets[k]=valFor(k)||"";
 }
 const fixed=m.env_vars?.fixed||{};
 for(const v of Object.values(fixed)){
  if(typeof v!=="string")continue;
  for(const z of v.matchAll(/\u007b\u007bENV(?::|_URLSAFE:)([^}]+)\u007d\u007d/g)){
   const k=z[1].trim(),pn=params[k]||slug(k).replace(/-/g,"_");
   if(!defaults[pn]&&!inputs[pn]&&!secrets[k]){
    defaults[pn]={type:"string",value:""};secrets[k]=ex(`defaults.${pn}`);
    warnings.push(`Undeclared ENV reference ${k}: empty default requires review`);
   }
  }
 }
 if(Object.keys(secrets).length)docs.push({apiVersion:"v1",kind:"Secret",metadata:{name:`${app}-secrets`},type:"Opaque",stringData:secrets});
 const vols={};for(const v of (m.volumes||[]))if(v.local_path)vols[String(v.local_path)]=v;
 const mounted=new Set((m.components||[]).flatMap(c=>(c.volumes||[]).map(String)));
 for(const v of Object.keys(vols))if(!mounted.has(v))warnings.push(`Unused volume ${v}`);
 const minSt=String(m.resources?.minimum?.storage||"1Gi"),sm=minSt.match(/^(\d+)(Mi|Gi|Ti)$/);
 const volStorage=(sm?Math.max(1,Math.ceil(Number(sm[1])/Math.max(1,Object.keys(vols).length))):1)+(sm?sm[2]:"Gi");
 for(const [k,v] of Object.entries(vols)){
  const vn=slug(k);
  docs.push({apiVersion:"v1",kind:"PersistentVolumeClaim",metadata:{name:`${app}-${vn}`},spec:{accessModes:["ReadWriteOnce"],resources:{requests:{storage:String(v.size||v.storage||volStorage)}}}});
 }
 const serviceName=n=>`${app}-${slug(n)}`;
 const replace=v=>String(v??"").replace(/\u007b\u007bSERVICE:([^}]+)\u007d\u007d/g,(_,n)=>serviceName(n))
  .replace(/\u007b\u007bENV(?::|_URLSAFE:)([^}]+)\u007d\u007d/g,(_,k)=>secretKeys.has(k)?`\u0024(${k})`:valFor(k)||`\u0024(${k})`);
 const components=m.components||[];
 if(!components.length)blockers.push("No components defined");
 const ingressComponents=components.filter(c=>(c.ports||[]).some(p=>p.ingress&&Number(p.port)>0));
 if(ingressComponents.length>1)warnings.push("Several components expose ingress; one host may create overlapping root routes");
 for(const c of components){
  const n=slug(c.name),typ=String(c.type||"deployment").toLowerCase(),image=String(c.image||"");
  if(!image){blockers.push(`${n}: missing image`);continue;}
  if(/BUILD_REQUIRED|REPLACE_OWNER|TODO|PLACEHOLDER/i.test(image))blockers.push(`${n}: build/replace placeholder image`);
  if(!["deployment","statefulset","job","cronjob"].includes(typ)){blockers.push(`${n}: unsupported component type ${typ}`);continue;}
  const mounts=[],pvols=[];
  for(const v of (c.volumes||[])){
   const def=vols[String(v)],vn=slug(v);
   if(!def){warnings.push(`${n}: unresolved volume ${v}`);continue;}
   mounts.push({name:vn,mountPath:String(def.container_path||"/data")});
   if(!def.container_path)warnings.push(`${n}: volume ${v} missing container_path`);
   if(!pvols.some(x=>x.name===vn))pvols.push({name:vn,persistentVolumeClaim:{claimName:`${app}-${vn}`}});
  }
  const env=[];
  for(const k of secretKeys)env.push({name:k,valueFrom:{secretKeyRef:{name:`${app}-secrets`,key:k}}});
  for(const [k,v] of Object.entries(fixed))if(!secretKeys.has(k))env.push({name:k,value:replace(v)});
  const compEnv=c.env||c.environment||{};
  if(Array.isArray(compEnv))for(const e of compEnv){if(e.name)env.push(e.valueFrom?{name:e.name,valueFrom:e.valueFrom}:{name:e.name,value:replace(e.value)});}
  else for(const [k,v] of Object.entries(compEnv)){if(!secretKeys.has(k))env.push({name:k,value:replace(v)});}
  const ports=(c.ports||[]).filter(p=>Number(p.port)>0).map(p=>({name:`p${p.port}`,containerPort:Number(p.port),protocol:["TCP","UDP","SCTP"].includes(String(p.protocol||"TCP").toUpperCase())?String(p.protocol||"TCP").toUpperCase():"TCP"}));
  const rs=c.resourceShare||{};
  const globalMin=m.resources?.minimum||{};
  const cpu=String(rs.minCpu||(components.length===1?globalMin.cpu:"100m")||"100m");
  const memory=String(rs.minMemory||(components.length===1?globalMin.memory:"128Mi")||"128Mi");
  const requests={cpu,memory},limits={};
  if(rs.maxCpu)limits.cpu=String(rs.maxCpu);if(rs.maxMemory)limits.memory=String(rs.maxMemory);
  const ctr={name:n,image,imagePullPolicy:"IfNotPresent",resources:{requests,...(Object.keys(limits).length?{limits}:{})},env,ports,volumeMounts:mounts};
  if(c.command?.length)ctr.command=c.command;
  if(c.args?.length)ctr.args=c.args;
  if(c.workingDir)ctr.workingDir=c.workingDir;
  const hc=m.health_check||{},hp=Number(hc.port||0);
  if(hp&&ports.some(p=>p.containerPort===hp)){
   const probe=hc.path?{httpGet:{path:String(hc.path),port:hp}}:{tcpSocket:{port:hp}};
   probe.periodSeconds=Number(hc.period_seconds||30);if(hc.initial_delay_seconds)probe.initialDelaySeconds=Number(hc.initial_delay_seconds);
   ctr.readinessProbe=probe;ctr.livenessProbe={...probe};
  }
  const pod={automountServiceAccountToken:false,containers:[ctr],volumes:pvols};
  if(c.terminationGracePeriodSeconds!==undefined)pod.terminationGracePeriodSeconds=Number(c.terminationGracePeriodSeconds);
  if(c.securityContext)ctr.securityContext=c.securityContext;
  if(c.podSecurityContext)pod.securityContext=c.podSecurityContext;
  const labels={"app.kubernetes.io/instance":app,"app.kubernetes.io/name":n};
  let work;
  if(typ==="job"||typ==="cronjob"){
   if(typ==="cronjob"&&!c.schedule)warnings.push(`${n}: cron schedule missing; emitted a one-shot Job`);
   work={apiVersion:"batch/v1",kind:"Job",metadata:{name:`${app}-${n}`,labels},spec:{backoffLimit:Number(c.backoffLimit??3),template:{metadata:{labels:{app:`${app}-${n}`}},spec:{...pod,restartPolicy:"OnFailure"}}}};
  }else if(typ==="statefulset"||mounts.length){
   work={apiVersion:"apps/v1",kind:"StatefulSet",metadata:{name:`${app}-${n}`,labels},spec:{serviceName:`${app}-${n}`,replicas:Number(c.replicas||1),selector:{matchLabels:{app:`${app}-${n}`}},template:{metadata:{labels:{app:`${app}-${n}`}},spec:pod}}};
  }else{
   work={apiVersion:"apps/v1",kind:"Deployment",metadata:{name:`${app}-${n}`,labels},spec:{replicas:Number(c.replicas||1),selector:{matchLabels:{app:`${app}-${n}`}},template:{metadata:{labels:{app:`${app}-${n}`}},spec:pod}}};
  }
  if(c.nodeSelector||c.affinity||c.tolerations||c.initContainers||c.sidecars||c.lifecycle)warnings.push(`${n}: scheduling/init/sidecar/lifecycle settings need manual mapping`);
  docs.push(work);
  if(!["job","cronjob"].includes(typ)&&ports.length){
   docs.push({apiVersion:"v1",kind:"Service",metadata:{name:serviceName(n)},spec:{type:"ClusterIP",selector:{app:`${app}-${n}`},ports:ports.map(p=>({name:p.name,port:p.containerPort,targetPort:p.name,protocol:p.protocol}))}});
   const pub=(c.ports||[]).filter(p=>p.ingress&&Number(p.port)>0);
   if(pub.length){
    if(pub.length>1)warnings.push(`${n}: only first of multiple public ports routed`);
    const publicPort=Number(pub[0].port),ingressName=`${app}-${n}-ingress`,svc=serviceName(n);
    const rule={host:`${host}.\u0024{{ SEALOS_CLOUD_DOMAIN }}`,http:{paths:[{path:"/",pathType:"Prefix",backend:{service:{name:svc,port:{number:publicPort}}}}]}};
    docs.push({apiVersion:"networking.k8s.io/v1",kind:"Ingress",metadata:{name:ingressName,annotations:{"kubernetes.io/ingress.class":"nginx","nginx.ingress.kubernetes.io/ssl-redirect":"true","nginx.ingress.kubernetes.io/proxy-read-timeout":"3600","nginx.ingress.kubernetes.io/proxy-send-timeout":"3600"}},spec:{rules:[rule],tls:[{hosts:[rule.host],secretName:"\u0024{{ SEALOS_CERT_SECRET_NAME }}"}]}});
   }
  }
 }
 if(m.networking?.host_ports?.length)warnings.push("Host-port publishing is not translated");
 if(m.dependencies)warnings.push("App dependency graph requires manual review");
 const spec={title:String(m.name||code),url:String(m.url||""),gitRepo:String(m.url||""),author:"KI Unit",description:String(m.description||"").slice(0,500),templateType:"inline",locale:"de",categories:[slug(m.category||"other")],defaults,inputs,draft:!!(warnings.length||blockers.length)};
 if(files.has(`${dir}/README.md`))spec.readme=`https://raw.githubusercontent.com/matze1127-debug/ki-unit-insula-100/main/${dir}/README.md`;
 const icon=files.has(`${dir}/icon.svg`)?"svg":files.has(`${dir}/icon.png`)?"png":null;
 if(icon)spec.icon=`https://raw.githubusercontent.com/matze1127-debug/ki-unit-insula-100/main/${dir}/icon.${icon}`;
 for(const resource of docs){
  resource.metadata=resource.metadata||{};
  resource.metadata.labels=resource.metadata.labels||{};
  resource.metadata.labels["cloud.sealos.io/app-deploy-manager"]=app;
  if(resource.kind==="Ingress")resource.metadata.labels["cloud.sealos.io/app-deploy-manager-domain"]=ex("defaults.app_host");
 }
 const appIngress=docs.find(resource=>resource.kind==="Ingress"&&resource.spec?.rules?.[0]?.host);
 if(appIngress){
  const appResource={apiVersion:"app.sealos.io/v1",kind:"App",metadata:{name:app,labels:{app,"cloud.sealos.io/app-deploy-manager":app}},spec:{data:{url:`https://${appIngress.spec.rules[0].host}`},displayType:"normal",name:String(m.name||code),type:"link"}};
  if(spec.icon)appResource.spec.icon=spec.icon;
  docs.push(appResource);
 }
 const templateDoc={apiVersion:"app.sealos.io/v1",kind:"Template",metadata:{name:code},spec};
 return {path:`template/${code}/index.yaml`,content:[templateDoc,...docs].map(x=>JSON.stringify(x,null,2)).join("\n---\n")+"\n",record:{id:code,name:m.name,version:m.version||null,resources:docs.length,casos_app_resource:!!appIngress,casos_manager_labels:true,warnings,blockers,draft:spec.draft}};
}
if(typeof module!=="undefined"&&module.exports)module.exports=buildTemplate;
