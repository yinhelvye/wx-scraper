"use client";

import { useCallback, useEffect, useRef, useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { AdminShell } from "@/components/admin/AdminShell";

const stages = {
  created: "待采集", extracted: "已采集", saving: "保存待确认", saved: "已保存",
  sending: "转交待确认", done: "已完成",
};

type ExtractRecord = {
  id: string; owner: string; site: string; channel: string; stage: keyof typeof stages;
  createdAt: number; updatedAt: number; templateId?: string; version: number;
};

type RecordListResponse = {
  items: ExtractRecord[];
  page: number;
  pageSize: number;
  total: number;
};

export default function ExtractRecordsAdminPage() {
  const [checking, setChecking] = useState(true);
  const [authed, setAuthed] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loading, setLoading] = useState(false);

  const sequence = useRef(0);
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const [data, setData] = useState<RecordListResponse>({ items: [], page: 1, pageSize: 10, total: 0 });

  const totalPages = useMemo(() => {
    return Math.max(1, Math.ceil(data.total / data.pageSize));
  }, [data.total, data.pageSize]);

  const loadRecords = useCallback(async (targetPage: number = 1) => {
    const currentPage = targetPage;
    const seq = ++sequence.current;
    setLoading(true);
    setError(null);

    try {
      const query = new URLSearchParams();
      query.set("page", String(currentPage));
      query.set("pageSize", String(pageSize));

      const response = await fetch(`/api/extract-records/list?${query.toString()}`, {
        method: "GET",
        credentials: "include",
      });
      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(result.error || result.message || "加载提取记录失败");
      }

      if (seq !== sequence.current) return;
      setPage(currentPage);
      setData(result.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载提取记录失败");
    } finally {
      if (seq === sequence.current) setLoading(false);
    }
  }, [pageSize]);

  useEffect(() => {
    const init = async () => {
      try {
        const response = await fetch("/api/admin/me", {
          method: "GET",
          credentials: "include",
        });
        const result = await response.json();
        if (response.ok && result.authenticated) {
          setAuthed(true);
        }
      } catch {
        setAuthed(false);
      } finally {
        setChecking(false);
      }
    };

    init();
  }, []);

  useEffect(() => {
    if (!authed) {
      return;
    }

    loadRecords(1);
  }, [authed, pageSize, loadRecords]);

  const handleLogin = async () => {
    if (!password.trim()) {
      setError("请输入管理员密码");
      return;
    }

    setLoginLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ password: password.trim() }),
      });
      const result = await response.json();

      if (!response.ok || !result.success) {
        throw new Error(result.error || result.message || "登录失败");
      }

      setAuthed(true);
      setPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败");
    } finally {
      setLoginLoading(false);
    }
  };

  const handleLogout = async () => {
    await fetch("/api/admin/logout", {
      method: "POST",
      credentials: "include",
    });
    setAuthed(false);
    setData({ items: [], page: 1, pageSize, total: 0 });
  };

  if (checking) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-sm text-gray-600">正在校验管理员身份...</div>
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 p-4">
        <Card className="w-full max-w-md p-6 space-y-4">
          <h1 className="text-xl font-semibold">管理员登录</h1>
          <Input
            type="password"
            placeholder="输入管理员密码"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                handleLogin();
              }
            }}
          />
          {error && <p className="text-sm text-red-600">{error}</p>}
          <Button className="w-full" onClick={handleLogin} disabled={loginLoading}>
            {loginLoading ? "登录中..." : "登录"}
          </Button>
        </Card>
      </div>
    );
  }

  return (
    <AdminShell
      title="模板提取记录"
      subtitle="仅显示新任务。写入待确认时请先人工核对，避免重复交付。"
      onLogout={handleLogout}
      actions={<Button variant="outline" onClick={() => loadRecords(1)} disabled={loading}>刷新</Button>}
    >
      <div className="max-w-7xl mx-auto space-y-4">

        {error && <p className="text-sm text-red-600">{error}</p>}

        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="bg-gray-100 text-left">
              {["更新时间", "任务编号", "访问码标识", "来源", "目标", "阶段", "版本", "模板编号"].map(x =>
                <th className="p-3" key={x}>{x}</th>)}
            </tr></thead>
            <tbody>{data.items.map(item => (
              <tr key={item.id} className="border-b">
                <td className="p-3">{new Date(item.updatedAt).toLocaleString()}</td>
                <td className="p-3 font-mono">{item.id}</td>
                <td className="p-3 font-mono">{item.owner}</td>
                <td className="p-3">{item.site}</td><td className="p-3">{item.channel}</td>
                <td className="p-3">{stages[item.stage]}</td><td className="p-3">{item.version}</td>
                <td className="p-3">{item.templateId || "-"}</td>
              </tr>
            ))}</tbody>
          </table>
        </Card>

        <div className="flex items-center justify-between">
          <div className="text-sm text-gray-600">共 {data.total} 条，当前第 {page}/{totalPages} 页</div>
          <div className="space-x-2">
            <Button variant="outline" disabled={page <= 1 || loading} onClick={() => loadRecords(page - 1)}>
              上一页
            </Button>
            <Button variant="outline" disabled={page >= totalPages || loading} onClick={() => loadRecords(page + 1)}>
              下一页
            </Button>
          </div>
        </div>
      </div>
    </AdminShell>
  );
}
