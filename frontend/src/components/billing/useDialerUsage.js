import { useCallback, useEffect, useState } from 'react';
import API from '../../api';

/** Loads /api/dialer-plan/usage (fair-use caps, today's calls, SMS, wallet). */
export default function useDialerUsage({ pollMs = 30000 } = {}) {
  const [usage, setUsage] = useState(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const res = await API.get('/api/dialer-plan/usage');
      if (res?.data?.success) setUsage(res.data);
    } catch {
      /* keep last value */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    if (!pollMs) return undefined;
    const id = setInterval(refresh, pollMs);
    return () => clearInterval(id);
  }, [refresh, pollMs]);

  return { usage, loading, refresh };
}
