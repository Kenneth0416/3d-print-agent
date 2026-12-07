import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import './pages.css';

export default function NotFound({ what = '页面' }: { what?: string }) {
  return (
    <AppShell title="找不到页面">
      <div className="empty pg-404">
        <div className="pg-404-code" aria-hidden="true">404</div>
        <h1 style={{ fontSize: 18, color: 'var(--text)' }}>这个{what}不存在</h1>
        <p style={{ margin: 0 }}>它可能已被删除、设为私密，或者链接有误。</p>
        <div className="pg-actions" style={{ justifyContent: 'center' }}>
          <Link to="/community" className="btn">逛逛社区</Link>
          <Link to="/" className="btn btn-primary">回到首页</Link>
        </div>
      </div>
    </AppShell>
  );
}
