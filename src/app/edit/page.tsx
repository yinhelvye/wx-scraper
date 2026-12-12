"use client";

import { useEffect, useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { QRCode } from "@/components/QRCode";

// 编辑器类型
type EditorType = "135" | "wechat" | "96";
// 接收编辑器类型
type ReceiveEditorType = "135" | "96" | "html" | null;
type CodePreview = {
  valid: boolean;
  maxUses: number;
  remainingUses: number;
  usedCount: number;
  isPermanent: boolean;
  reason?: string;
};

export default function EditPage() {
  const [editorType, setEditorType] = useState<EditorType>("135");
  const [templateUrl, setTemplateUrl] = useState<string>("");
  const [receiveEditorType, setReceiveEditorType] = useState<ReceiveEditorType>("135");
  const [receiverId, setReceiverId] = useState<string>("");
  const [accessCode, setAccessCode] = useState<string>("");
  const [codeCheckLoading, setCodeCheckLoading] = useState(false);
  const [codePreview, setCodePreview] = useState<CodePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{type: 'success' | 'error' | 'info', text: string} | null>(null);
  const [extractedHtml, setExtractedHtml] = useState<string>("");
  
  const [taskId, setTaskId] = useState("");
  const [started, setStarted] = useState(false);
  useEffect(() => {
    const previous = localStorage.getItem("wxTask");
    if (previous) {
      setTaskId(previous);
      setStarted(true);
    }
    if (location.search) history.replaceState(null, "", location.pathname);
  }, []);

  useEffect(() => {
    const normalizedCode = accessCode.trim();
    if (!normalizedCode || taskId) {
      setCodePreview(null);
      setCodeCheckLoading(false);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        setCodeCheckLoading(true);
        const response = await fetch('/api/access-code/check', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            code: normalizedCode
          })
        });

        const result = await response.json();
        if (cancelled) {
          return;
        }

        if (!response.ok || !result.success) {
          setCodePreview({
            valid: false, maxUses: 0,
            remainingUses: result.data?.remainingUses ?? 0,
            usedCount: result.data?.usedCount ?? 0,
            isPermanent: Boolean(result.data?.isPermanent),
            reason: result.error || result.message || '访问码无效',
          });
          return;
        }

        setCodePreview({
          valid: true, maxUses: result.data.maxUses,
          remainingUses: result.data?.remainingUses ?? 0,
          usedCount: result.data?.usedCount ?? 0,
          isPermanent: Boolean(result.data?.isPermanent),
        });
      } catch {
        if (!cancelled) {
          setCodePreview({
            valid: false, maxUses: 0,
            remainingUses: 0,
            usedCount: 0,
            isPermanent: false,
            reason: '访问码校验失败，请稍后重试',
          });
        }
      } finally {
        if (!cancelled) {
          setCodeCheckLoading(false);
        }
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [accessCode, taskId]);

  const handleConfirm = async () => {
    if (loading || !receiveEditorType) return;
    setLoading(true);
    setExtractedHtml("");
    setMessage({ type: "info", text: "正在处理，请保留本页。断线后可用相同参数继续。" });
    try {
      const id = taskId || Date.now() + "-" + crypto.randomUUID();
      localStorage.setItem("wxTask", id);
      setTaskId(id);
      setStarted(true);
      const response = await fetch("/api/tasks", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id, resumeOnly: Boolean(taskId), code: accessCode.trim(), site: editorType, source: templateUrl.trim(),
          channel: receiveEditorType, receiverId: receiveEditorType === "html" ? "" : receiverId.trim(),
        }),
        signal: AbortSignal.timeout(85000),
      });
      const result = await response.json();
      if (!response.ok || !result.success || result.data.id !== id) {
        setMessage({ type: "error", text: result.error || "未确认完成，请继续原任务" });
        return;
      }
      setExtractedHtml(result.data.content ?? "");
      setMessage({ type: "success", text: result.data.content ? "源码提取完成" : "已确认交付，模板编号 " + result.data.templateId });
    } catch {
      setMessage({ type: "error", text: "无法确认结果，请保持参数不变并继续原任务。" });
    } finally {
      setLoading(false);
      setCodePreview(null);
    }
  };

  return (
    <div 
      className="flex min-h-screen bg-page-background" 
      style={{ backgroundImage: 'url(https://weball.baigekeji.com/tmp/static/pc-bg.png)', backgroundSize: '100% 100%' }}
    >     
      <div className="flex flex-1 justify-center items-center">
        <div className="w-full max-w-md mx-auto">
          <Card className="rounded-3xl overflow-hidden border-0 shadow-lg">
            <div className="p-6 space-y-6">
              <fieldset disabled={loading} className="space-y-6">
              <div className="space-y-4">
                <h2 className="text-lg font-bold border-l-4 border-blue-500 pl-2">模板选择</h2>

                <Input
                  className="rounded-md"
                  placeholder="输入访问码"
                  value={accessCode}
                  onChange={(e) => setAccessCode(e.target.value)}
                />
                <p className="text-sm text-gray-500">续传请重新输入原访问码、来源和接收方式。</p>
                {codeCheckLoading && <p className="text-sm text-blue-600">正在校验访问码...</p>}
                {!codeCheckLoading && codePreview?.valid && (
                  <p className="text-sm text-green-600">
                    {codePreview.isPermanent
                      ? `访问码有效（永久有效），已累计使用 ${codePreview.usedCount} 次`
                      : `访问码有效：已使用 ${codePreview.usedCount}/${codePreview.maxUses} 次，剩余 ${codePreview.remainingUses} 次`}
                  </p>
                )}
                {!codeCheckLoading && codePreview && !codePreview.valid && (
                  <p className="text-sm text-red-600">访问码无效：{codePreview.reason || "请检查后重试"}</p>
                )}
                
                <div className="flex items-center space-x-4 flex-wrap">
                  <div className="flex items-center space-x-2 mb-2">
                    <Checkbox 
                      id="editor135" 
                      checked={editorType === "135"}
                      onCheckedChange={() => setEditorType("135")}
                    />
                    <Label htmlFor="editor135">135编辑器</Label>
                  </div>
                  
                  <div className="flex items-center space-x-2 mb-2">
                    <Checkbox 
                      id="editorWechat" 
                      checked={editorType === "wechat"}
                      onCheckedChange={() => setEditorType("wechat")}
                    />
                    <Label htmlFor="editorWechat">微信公众号</Label>
                  </div>
                  
                  <div className="flex items-center space-x-2 mb-2">
                    <Checkbox 
                      id="editor96" 
                      checked={editorType === "96"}
                      onCheckedChange={() => setEditorType("96")}
                    />
                    <Label htmlFor="editor96">96微信编辑器</Label>
                  </div>
                </div>
                
                <Input
                  className="rounded-md"
                  placeholder={
                    editorType === "135" ? "输入模板ID" : 
                    editorType === "96" ? "输入模板ID" : 
                    "输入公众号文章URL"
                  }
                  value={templateUrl}
                  onChange={(e) => setTemplateUrl(e.target.value)}
                />
                {editorType === "135" && (
                  <p className="text-sm text-gray-500">支持会员/付费全文模板！</p>
                )}
                {editorType === "wechat" && (
                  <p className="text-sm text-gray-500">输入微信公众号文章完整URL，例如https://mp.weixin.qq.com/s/xxx</p>
                )}
                {editorType === "96" && (
                  <p className="text-sm text-gray-500">输入96微信编辑器模板ID，例如21658</p>
                )}
              </div>

              {/* 接收账户部分 */}
              <div className="space-y-4">
                <h2 className="text-lg font-bold border-l-4 border-blue-500 pl-2">接收账户</h2>
                
                <div className="border rounded-md p-4 space-y-3">
                  <div className="space-y-2">
                    <p className="text-sm font-medium mb-1">选择接收编辑器：</p>
                    
                    <div className="flex items-center space-x-4 flex-wrap">
                      <div className="flex items-center space-x-2 mb-1">
                        <Checkbox 
                          id="receive135" 
                          checked={receiveEditorType === "135"}
                          onCheckedChange={() => setReceiveEditorType("135")}
                        />
                        <Label htmlFor="receive135">135编辑器</Label>
                      </div>
                      
                      <div className="flex items-center space-x-2 mb-1">
                        <Checkbox 
                          id="receive96" 
                          checked={receiveEditorType === "96"}
                          onCheckedChange={() => setReceiveEditorType("96")}
                        />
                        <Label htmlFor="receive96">96微信编辑器</Label>
                      </div>

                      <div className="flex items-center space-x-2 mb-1">
                        <Checkbox 
                          id="receiveHtml" 
                          checked={receiveEditorType === "html"}
                          onCheckedChange={() => setReceiveEditorType("html")}
                        />
                        <Label htmlFor="receiveHtml">仅提取源码</Label>
                      </div>
                    </div>
                  </div>
                  
                  {receiveEditorType && receiveEditorType !== 'html' && (
                    <div>
                      <Input
                        id="receiverId"
                        className="rounded-md"
                        placeholder={`输入${receiveEditorType === "135" ? "135编辑器" : "96微信编辑器"}用户ID`}
                        value={receiverId}
                        onChange={(e) => setReceiverId(e.target.value)}
                      />
                    </div>
                  )}
                </div>
              </div>

              </fieldset>
              <p className="text-sm text-gray-600">导出使用服务端共享账号，只能发给访问码绑定的收件人。首次确认扣次，24 小时内可继续同一任务。</p>
              <Input aria-label="任务编号" maxLength={50} placeholder="继续历史任务时填写原任务编号"
                value={taskId} disabled={loading} readOnly={started}
                onChange={e => setTaskId(e.target.value.trim())} />

              {/* 消息提示 */}
              {message && (
                <div className={`p-3 rounded-md text-sm ${
                  message.type === 'success' ? 'bg-green-100 text-green-800' : 
                  message.type === 'error' ? 'bg-red-100 text-red-800' :
                  'bg-blue-100 text-blue-800'
                }`}>
                  {message.text}
                </div>
              )}

              {/* 确认按钮 */}
              <Button 
                className="w-full bg-blue-500 hover:bg-blue-600 text-white py-3 rounded-md"
                onClick={handleConfirm}
                disabled={loading || !accessCode.trim() || !templateUrl.trim() || (receiveEditorType !== "html" && !receiverId.trim())}
              >
                {loading ? '处理中...' : taskId ? '继续或取回原任务' : '确认并扣次'}
              </Button>

              {taskId && <Button variant="outline" disabled={loading} onClick={() => {
                if (!confirm("请先核实原任务结果。新任务会再次扣次，可能重复交付。确认新建？")) return;
                if (localStorage.getItem("wxTask") === taskId) localStorage.removeItem("wxTask");
                setTaskId("");
                setStarted(false);
                setMessage(null);
                setExtractedHtml("");
              }}>新建其他任务</Button>}

              {/* 源代码输出区域 */}
              {extractedHtml && receiveEditorType === 'html' && (
                <div className="mt-4 p-4 border rounded shadow-sm bg-gray-50 flex flex-col gap-2">
                  <h3 className="text-sm font-semibold border-l-4 border-green-500 pl-2">提取的源码代码：</h3>
                  <textarea 
                      className="w-full h-40 text-xs p-2 border rounded" 
                      readOnly 
                      value={extractedHtml}
                  />
                  <Button 
                      className="mt-2 text-xs bg-green-500 hover:bg-green-600 self-end" 
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(extractedHtml);
                          alert("复制成功");
                        } catch { alert("无法自动复制，请手动全选源码复制。"); }
                      }}
                  >
                      复制源码
                  </Button>
                </div>
              )}
            </div>
          </Card>
        </div>
      </div>

      {/* 右侧说明部分 */}
      <div className="hidden lg:flex flex-1 flex-col justify-center items-center p-8">
        <div className="max-w-md text-center">
          <h1 className="text-3xl font-bold text-green-500 mb-6">公众号模板提取New</h1>
          <p className="text-lg mb-6">
            多平台互通，A平台的模板可发送到A平台，也可以发送到B平台、C平台等。
          </p>
          <p className="text-lg mb-8">
            兑换成功后，请到&ldquo;我的文章&rdquo;查看！
          </p>

          <div className="border-4 border-green-500 inline-block p-2 rounded-lg">
            <QRCode size={200} />
          </div>
        </div>
      </div>
    </div>
  );
} 
