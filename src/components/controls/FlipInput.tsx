import {useContext,useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Delete} from 'lucide-react';
import {NativeControlButton as Button} from './NativeControlButton';
import './flipInput.css';

import {InputMode} from './inputMode';
type Common={label:string;value:string;change:(value:string)=>void;disabled?:boolean};
type SheetProps={label:string;close:()=>void;children:ReactNode};
function Sheet({label,close,children}:SheetProps) {
  const {light}=useContext(InputMode);
  const panel=useRef<HTMLDivElement>(null);
  const dismiss=useRef(close);
  dismiss.current=close;
  const host=document.querySelector('ion-app')??document.body;
  useLayoutEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;
    if(previous?.matches('input,textarea'))previous.blur();
    const root=panel.current?.parentElement;
    const blocked=[...host.children].filter((n):n is HTMLElement=>n instanceof HTMLElement && n!==root && !n.inert);
    blocked.forEach(n=>{n.inert=true;});
    panel.current?.focus({preventScroll:true});
    const hide=()=>dismiss.current();
    const visibility=()=>{if(document.hidden)hide();};
    const key=(e:KeyboardEvent)=>{
      if(e.isComposing)return;
      if(e.key==='Escape'){e.preventDefault();hide();}
      if(e.key==='Tab'){
        const buttons=Array.from(panel.current?.querySelectorAll<HTMLElement>('button:enabled,input:enabled,textarea:enabled,[tabindex="0"]')??[]);
        const index=buttons.indexOf(document.activeElement as HTMLButtonElement);
        e.preventDefault();
        buttons[index<0?(e.shiftKey?buttons.length-1:0):(index+(e.shiftKey?-1:1)+buttons.length)%buttons.length]?.focus();
      }
      e.stopPropagation();
    };
    window.addEventListener('keydown',key,true);
    window.addEventListener('pagehide',hide);
    document.addEventListener('visibilitychange',visibility);
    return ()=>{
      window.removeEventListener('keydown',key,true);
      window.removeEventListener('pagehide',hide);
      document.removeEventListener('visibilitychange',visibility);
      blocked.forEach(n=>{n.inert=false;});
      if(previous?.isConnected && previous.tagName==='BUTTON')previous.focus({preventScroll:true});
    };
  },[host]);
  return createPortal(<div className={'evo-backdrop'+(light?' evo-light':'')}
    onClick={e=>{e.stopPropagation();if(e.target===e.currentTarget)close();}}
    onPointerDown={e=>e.stopPropagation()} onTouchStart={e=>e.stopPropagation()}>
    <div ref={panel} role="dialog" aria-modal="true" aria-label={label} className="evo-sheet" tabIndex={-1}>
      <div className="evo-heading"><strong>{label}</strong>
        <Button className="evo-link" controlSize="M44" onClick={close}>キャンセル</Button>
      </div>{children}
    </div>
  </div>,host);
}

export function Numeric({children,...props}:NumberProps & {children?:ReactNode}) {
  const {flipped}=useContext(InputMode);
  if(flipped)return <FlipNumber {...props}/>;
  return <>{children??<input type="number" className="swiper-no-swiping" aria-label={props.label}
    name={props.name} required={!!props.name && !props.optional} min={props.min} max={props.max} step={props.step??'any'} value={props.value}
    placeholder={props.placeholder} disabled={props.disabled} onChange={e=>props.change(e.target.value)}/>}</>;
}

type NumberProps=Common & {min:number;max?:number;step?:number;optional?:boolean;name?:string;placeholder?:string};
function FlipNumber({label,value,change,min,max,step,optional,name,disabled,placeholder}:NumberProps) {
  const [draft,setDraft]=useState<string>();
  const fresh=useRef(true);
  const {flipped}=useContext(InputMode);
  useEffect(()=>{if(!flipped||disabled)setDraft(undefined);},[flipped,disabled]);
  const valid=draft!==undefined && ((optional && draft==='') || (/^\d+(\.\d+)?$/.test(draft) &&
    Number.isFinite(+draft) && +draft>=min && (max===undefined || +draft<=max) &&
    (!step||Math.abs(+draft/step-Math.round(+draft/step))<1e-7)));
  const press=(ch:string)=>{
    let s=draft??'';
    if(ch==='⌫')s=s.slice(0,-1);
    else {
      if(fresh.current)s='';
      if(ch==='.'&&s.includes('.'))return;
      if(ch==='.'&&!s)s+='0';
      if(s.length<16)s+=ch;
    }
    fresh.current=false;setDraft(s);
  };
  return <>
    {name && <input type="hidden" name={name} value={value}/>}
    <Button controlSize="M44" aria-label={label} disabled={disabled} className="evo-pick swiper-no-swiping"
      aria-haspopup="dialog" onClick={()=>{fresh.current=true;setDraft(value);}}>{value||placeholder||'入力'}</Button>
    {draft!==undefined && !disabled && <Sheet label={label} close={()=>setDraft(undefined)}>
      <output>{draft||'　'}</output>
      <div className="evo-keys">{['1','2','3','4','5','6','7','8','9',step===1?'クリア':'.','0','⌫'].map(ch=>
        <Button controlSize="M44" key={ch} aria-label={ch==='⌫'?'一文字削除':ch}
          onClick={()=>ch==='クリア'?setDraft(''):press(ch)}>{ch==='⌫'?<Delete size={22}/>:ch}</Button>)}</div>
      {!valid && draft && <small role="status">{max!==undefined?min+'〜'+max+'で入力してください。':'数値を確認してください。'}</small>}
      <div className="evo-pair">
        {step!==1 && <Button controlSize="M44" onClick={()=>setDraft('')}>クリア</Button>}
        <Button controlSize="M44" className="evo-ok" disabled={!valid} onClick={()=>{change(draft);setDraft(undefined);}}>決定</Button>
      </div>
    </Sheet>}
  </>;
}
