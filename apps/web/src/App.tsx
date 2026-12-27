import type { ReactNode } from 'react';
import { BrowserRouter, NavLink, Outlet, Route, Routes } from 'react-router-dom';
import Home from './app/pages/Home';
import Published from './app/pages/Published';
import Projects from './app/pages/Projects';
import Settings from './app/pages/Settings';
import Workspace from './app/pages/Workspace';

function NavItem({ to, end, children }: { to: string; end?: boolean; children: ReactNode }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        `rounded-md px-3 py-1.5 transition-colors ${
          isActive ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
        }`
      }
    >
      {children}
    </NavLink>
  );
}

function Layout() {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-14 w-full max-w-5xl items-center justify-between px-4">
          <NavLink to="/" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            Atoms
            <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-white">
              MVP
            </span>
          </NavLink>
          <nav className="flex items-center gap-1 text-sm">
            <NavItem to="/" end>
              首页
            </NavItem>
            <NavItem to="/projects">我的项目</NavItem>
            <NavItem to="/settings">设置</NavItem>
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-10">
        <Outlet />
      </main>

      <footer className="border-t border-slate-200 py-4 text-center text-xs text-slate-500">
        T1 工程骨架 · 各页面功能随 T2–T11 接入
      </footer>
    </div>
  );
}

function NotFound() {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-8 text-center">
      <h1 className="text-lg font-semibold text-slate-900">页面不存在</h1>
      <p className="mt-2 text-sm text-slate-500">请检查地址，或回到首页重新开始。</p>
    </section>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/" element={<Home />} />
          <Route path="/projects" element={<Projects />} />
          <Route path="/projects/:id" element={<Workspace />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/p/:slug" element={<Published />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
