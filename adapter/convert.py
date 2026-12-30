#!/usr/bin/env python3
"""Convert KI Unit Insula manifests into CasOS/Sealos app templates.

Conservative policy: translate known Kubernetes primitives; flag semantics that
cannot be represented and mark those templates draft instead of silently
pretending they are production-ready.
"""
from __future__ import annotations
import argparse, json, re, sys
from pathlib import Path
import yaml

SOURCE = "https://github.com/matze1127-debug/ki-unit-insula-100"
OUT = Path("template")
KNOWN_COMPONENT_TYPES = {"deployment", "statefulset"}
TOKEN = re.compile(r"\{\{(SERVICE|ENV_URLSAFE|PARAM):([^}]+)\}\}")

def slug(s):
    s = re.sub(r"[^a-z0-9-]+", "-", str(s).lower()).strip("-")
    return s[:50] or "kiunit-app"

def quantity_cpu(v, default="100m"):
    if v is None: return default
    s = str(v).strip()
    if s.endswith("m"): return s
    try:
        n = float(s)
        return f"{int(n*1000)}m" if n < 1 else str(int(n)) if n.is_integer() else str(n)
    except Exception: return default

def quantity_mem(v, default="128Mi"):
    if v is None: return default
    s = str(v).strip()
    return s if re.match(r"^[0-9]+(Ki|Mi|Gi|Ti)$", s) else default

def render_tokens(value, app_name):
    if not isinstance(value, str): return value
    def sub(m):
        kind, key = m.group(1), m.group(2).strip()
        if kind == "SERVICE": return f"${{{{ defaults.app_name }}}}-{slug(key)}"
        return f"${{{{ defaults.{slug(key).replace('-', '_')} }}}}"
    return TOKEN.sub(sub, value)

def env_parameters(manifest, defaults, inputs, warnings):
    params = manifest.get("parameters") or []
    for p in params:
        key = str(p.get("key", "")).strip()
        if not key: continue
        pname = slug(key).replace("-", "_")
        typ = str(p.get("type", "string")).lower()
        default = p.get("default")
        if typ == "secret":
            defaults[pname] = {"type":"string","value":"${{ random(32) }}"}
        elif default is not None:
            defaults[pname] = {"type":"string","value":str(default)}
        else:
            inputs[pname] = {
                "description": str(p.get("description") or p.get("label") or key),
                "type": "string" if typ not in ("boolean","number","choice","select") else
                        {"boolean":"boolean","number":"number","choice":"choice","select":"choice"}[typ],
                "required": bool(p.get("required", False)),
            }
            if typ in ("choice","select") and p.get("options"):
                inputs[pname]["options"] = [str(x) for x in p["options"]]
            if p.get("required") and typ == "secret":
                warnings.append(f"required secret parameter {key} has no safe CasOS input mapping")
    env = manifest.get("env_vars") or {}
    for key in env.get("generated", []) or []:
        pname = slug(key).replace("-", "_")
        defaults.setdefault(pname, {"type":"string","value":"${{ random(32) }}"})
    return env

def convert(src, app_dir, report):
    mpath = app_dir / "manifest.json"
    try: m = json.loads(mpath.read_text())
    except Exception as e:
        report["errors"].append({"app":app_dir.name,"error":f"manifest read: {e}"}); return
    code = slug(m.get("code") or app_dir.name)
    warnings = []
    defaults = {
        "app_name":{"type":"string","value":f"{code}-${{{{ random(6) }}}}"},
        "app_host":{"type":"string","value":f"{code}-${{{{ random(8) }}}}"},
    }
    inputs = {}
    envspec = env_parameters(m, defaults, inputs, warnings)
    components = m.get("components") or []
    if not components:
        warnings.append("manifest has no components")
    docs = []
    pvc_by_local = {}
    global_vols = {str(v.get("local_path")):v for v in (m.get("volumes") or []) if v.get("local_path")}
    # PVCs are generated per component mount to avoid accidental cross-component RWO sharing.
    for comp in components:
        ctype = str(comp.get("type","deployment")).lower()
        cname = slug(comp.get("name") or code)
        if ctype not in KNOWN_COMPONENT_TYPES:
            warnings.append(f"unsupported component type {ctype} ({cname})")
        image = comp.get("image")
        if not image:
            warnings.append(f"component {cname} has no image")
            continue
        labels = {"app.kubernetes.io/instance":"${{ defaults.app_name }}","app.kubernetes.io/name":cname}
        mounts, claims = [], []
        for vref in comp.get("volumes") or []:
            v = global_vols.get(str(vref))
            if not v:
                warnings.append(f"component {cname}: unresolved volume reference {vref}")
                continue
            local = slug(vref)
            claim = f"${{{{ defaults.app_name }}}}-{cname}-{local}"
            mount = v.get("container_path")
            if not mount:
                warnings.append(f"volume {vref} has no container_path"); continue
            mounts.append({"name":local,"mountPath":str(mount)})
            storage = ((m.get("resources") or {}).get("minimum") or {}).get("storage","1Gi")
            storage = str(storage) if re.match(r"^[0-9]+(Mi|Gi|Ti)$",str(storage)) else "1Gi"
            docs.append({"apiVersion":"v1","kind":"PersistentVolumeClaim","metadata":{"name":claim,"labels":labels},
                "spec":{"accessModes":["ReadWriteOnce"],"resources":{"requests":{"storage":storage}}}})
            claims.append({"name":local,"persistentVolumeClaim":{"claimName":claim}})
        envs = []
        fixed = envspec.get("fixed") or {}
        for k,v in fixed.items():
            envs.append({"name":str(k),"value":render_tokens(v,code)})
        for k in envspec.get("generated") or []:
            pname=slug(k).replace("-","_")
            envs.append({"name":str(k),"value":f"${{{{ defaults.{pname} }}}}"})
        for p in m.get("parameters") or []:
            k=str(p.get("key",""))
            if k and (k in (envspec.get("configurable") or []) or p.get("required") or p.get("default") is not None):
                pname=slug(k).replace("-","_")
                if not any(x["name"]==k for x in envs):
                    envs.append({"name":k,"value":f"${{{{ defaults.{pname} }}}}"})
        ports = []
        for i,p in enumerate(comp.get("ports") or []):
            port=int(p.get("port",0) or 0)
            if not port: continue
            ports.append({"name":f"p{port}","containerPort":port,"protocol":str(p.get("protocol","TCP")).upper()})
        resources = comp.get("resourceShare") or {}
        mincpu=quantity_cpu(resources.get("minCpu"),"100m")
        minmem=quantity_mem(resources.get("minMemory"),"128Mi")
        cobj={"name":cname,"image":str(image),"imagePullPolicy":"IfNotPresent",
              "resources":{"requests":{"cpu":mincpu,"memory":minmem}},
              "env":envs,"ports":ports,"volumeMounts":mounts}
        if comp.get("command"): cobj["command"]=comp["command"]
        if comp.get("args"): cobj["args"]=comp["args"]
        if comp.get("workingDir"): cobj["workingDir"]=comp["workingDir"]
        hc=m.get("health_check") or {}
        if hc and ports:
            hp=int(hc.get("port") or ports[0]["containerPort"])
            probe={"tcpSocket":{"port":hp},"periodSeconds":int(hc.get("period_seconds",30))}
            if hc.get("initial_delay_seconds"): probe["initialDelaySeconds"]=int(hc["initial_delay_seconds"])
            if hc.get("path"):
                probe={"httpGet":{"path":str(hc["path"]),"port":hp},"periodSeconds":int(hc.get("period_seconds",30))}
                if hc.get("initial_delay_seconds"): probe["initialDelaySeconds"]=int(hc["initial_delay_seconds"])
            cobj["readinessProbe"]=probe
        podspec={"automountServiceAccountToken":False,"containers":[cobj],"volumes":claims}
        workload_kind="StatefulSet" if mounts or ctype=="statefulset" else "Deployment"
        wname=f"${{{{ defaults.app_name }}}}-{cname}"
        if workload_kind=="StatefulSet":
            obj={"apiVersion":"apps/v1","kind":"StatefulSet","metadata":{"name":wname,"labels":labels},
                 "spec":{"serviceName":wname,"replicas":1,"selector":{"matchLabels":{"app":wname}},
                         "template":{"metadata":{"labels":{"app":wname}},"spec":podspec}}}
        else:
            obj={"apiVersion":"apps/v1","kind":"Deployment","metadata":{"name":wname,"labels":labels},
                 "spec":{"replicas":1,"selector":{"matchLabels":{"app":wname}},
                         "template":{"metadata":{"labels":{"app":wname}},"spec":podspec}}}
        # Keep app selector labels unique and consistent.
        obj["spec"]["selector"]["matchLabels"]={"app":wname}
        obj["spec"]["template"]["metadata"]["labels"]={"app":wname}
        docs.append(obj)
        exposed=[]
        for p in comp.get("ports") or []:
            port=int(p.get("port",0) or 0)
            if port: exposed.append({"name":f"p{port}","port":port,"targetPort":port,"protocol":str(p.get("protocol","TCP")).upper()})
        if exposed:
            svc=f"${{{{ defaults.app_name }}}}-{cname}"
            docs.append({"apiVersion":"v1","kind":"Service","metadata":{"name":svc},
                         "spec":{"type":"ClusterIP","selector":{"app":wname},"ports":exposed}})
            for p in comp.get("ports") or []:
                if p.get("ingress"):
                    if len([x for x in comp.get("ports",[]) if x.get("ingress")])>1:
                        warnings.append(f"{cname}: multiple ingress ports; all published as separate Ingress resources")
                    port=int(p["port"])
                    docs.append({"apiVersion":"networking.k8s.io/v1","kind":"Ingress",
                      "metadata":{"name":f"${{{{ defaults.app_name }}}}-{cname}-{port}","annotations":{"kubernetes.io/ingress.class":"nginx","nginx.ingress.kubernetes.io/ssl-redirect":"true"}},
                      "spec":{"rules":[{"host":"${{ defaults.app_host }}.${{ SEALOS_CLOUD_DOMAIN }}","http":{"paths":[{"path":"/","pathType":"Prefix","backend":{"service":{"name":svc,"port":{"number":port}}}]}}}],
                              "tls":[{"hosts":["${{ defaults.app_host }}.${{ SEALOS_CLOUD_DOMAIN }}"],"secretName":"${{ SEALOS_CERT_SECRET_NAME }}"}]}})
    # Preserve unsupported top-level semantics in report and prevent false production readiness.
    for field in ("networking","dependencies","policies","jobs","cronjobs","configMaps","secrets","initContainers"):
        if m.get(field): warnings.append(f"top-level field '{field}' needs manual review")
    for comp in components:
        for field in ("lifecycle","securityContext","initContainers","sidecars","nodeSelector","affinity","tolerations"):
            if comp.get(field): warnings.append(f"{comp.get('name','component')}: '{field}' not translated")
    spec={
      "title":str(m.get("name") or code),"url":str(m.get("url") or SOURCE),
      "gitRepo":str(m.get("url") or SOURCE),"author":"KI Unit",
      "description":str(m.get("description") or "")[:500],
      "readme":f"https://raw.githubusercontent.com/matze1127-debug/ki-unit-insula-100/main/{app_dir.name}/README.md",
      "icon":f"https://raw.githubusercontent.com/matze1127-debug/ki-unit-insula-100/main/{app_dir.name}/icon.svg",
      "templateType":"inline","locale":"de","categories":[slug(m.get("category") or "other")],
      "defaults":defaults,"inputs":inputs,
      "draft":bool(warnings)
    }
    # Avoid empty/unsupported icon URLs when the source has no icon.
    if not (app_dir/"icon.svg").exists() and not (app_dir/"icon.png").exists(): spec.pop("icon",None)
    header={"apiVersion":"app.sealos.io/v1","kind":"Template","metadata":{"name":code},"spec":spec}
    outdir=OUT/code
    outdir.mkdir(parents=True,exist_ok=True)
    (outdir/"index.yaml").write_text(yaml.safe_dump(header,sort_keys=False,allow_unicode=True)+"---\n"+yaml.safe_dump_all(docs,sort_keys=False,allow_unicode=True),encoding="utf-8")
    report["apps"].append({"id":code,"title":spec["title"],"version":m.get("version"),"status":"draft" if warnings else "converted","warnings":warnings,"resources":len(docs)})

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--source",default="source")
    args=ap.parse_args()
    root=Path(args.source)
    report={"source":SOURCE,"catalog":"kiunit","total_manifests":0,"apps":[],"errors":[]}
    for d in sorted(root.glob("kiunit-*")):
        if (d/"manifest.json").is_file():
            report["total_manifests"]+=1
            convert(root,d,report)
    report["converted"]=len(report["apps"])
    report["draft"]=sum(x["status"]=="draft" for x in report["apps"])
    report["ready_static"]=sum(x["status"]=="converted" for x in report["apps"])
    report["errors_count"]=len(report["errors"])
    Path("catalog-report.json").write_text(json.dumps(report,indent=2,ensure_ascii=False)+"\n",encoding="utf-8")
    print(json.dumps({k:report[k] for k in ("total_manifests","converted","draft","ready_static","errors_count")},indent=2))
    if report["errors"]: sys.exit(1)
if __name__=="__main__": main()
