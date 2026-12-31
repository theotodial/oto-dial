import { useEffect, useRef, useState } from 'react';
import PrefetchLink from '../components/PrefetchLink';
import Navbar from '../components/Navbar';
import NewHeroSection from '../components/homepage/NewHeroSection';
import WhyOtodialSection from '../components/homepage/WhyOtodialSection';
import FreeUSNumberSection from '../components/homepage/FreeUSNumberSection';
import OtpVerificationSection from '../components/homepage/OtpVerificationSection';
import NewFeaturesSection from '../components/homepage/NewFeaturesSection';
import NewHowItWorks from '../components/homepage/NewHowItWorks';
import NewPricingSection from '../components/homepage/NewPricingSection';
import FairUseSection from '../components/homepage/FairUseSection';
import BuiltForSection from '../components/homepage/BuiltForSection';
import UseCasesSection from '../components/homepage/UseCasesSection';
import FaqSection from '../components/homepage/FaqSection';
import NewFooter from '../components/homepage/NewFooter';
import HomepageRenderer from '../components/site/HomepageRenderer';
import SiteHeader from '../components/site/SiteHeader';
import HomeConfidenceStrip from '../components/homepage/HomeConfidenceStrip';
import { fetchHomepageStructure, fetchPublicSeoSettings } from '../services/siteService';
import { applySeoSettingsToDocument, DEFAULT_HOME_DOCUMENT_SEO } from '../utils/seo';
import { billingPlanUrl } from '../utils/billingPlanLink';
import HomeVoice from './HomeVoice';

function Home() {
  const [dynamic, setDynamic] = useState(null);
  const [, setDynamicError] = useState('');
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    let didFallback = false;
    const fallbackTimer = setTimeout(() => {
      didFallback = true;
      if (isMountedRef.current) setDynamicError('timeout');
    }, 1200);

    const load = async () => {
      try {
        const [homepage, seo] = await Promise.all([
          fetchHomepageStructure(),
          fetchPublicSeoSettings().catch(() => null),
        ]);
        if (!isMountedRef.current) return;
        const cmsHomepagePublished = homepage?.published === true && Array.isArray(homepage?.sections) && homepage.sections.length > 0;
        // The static OTO Voice homepage owns its <head> through RouteSeo. Only the published CMS homepage
        // applies the CMS SEO settings, which would otherwise overwrite the OTO Voice title and Twitter tags.
        if (seo && cmsHomepagePublished) {
          applySeoSettingsToDocument(seo, { sections: homepage?.sections || [] });
        }
        if (
          homepage?.published === true &&
          Array.isArray(homepage?.sections) &&
          homepage.sections.length > 0
        ) {
          setDynamic(homepage);
          setDynamicError('');
        } else if (!didFallback) {
          setDynamic(null);
        }
      } catch (_err) {
        if (!isMountedRef.current) return;
        setDynamic(null);
        setDynamicError('error');
      } finally {
        clearTimeout(fallbackTimer);
      }
    };

    load();
    return () => {
      isMountedRef.current = false;
      clearTimeout(fallbackTimer);
    };
  }, []);

  if (dynamic && Array.isArray(dynamic.sections) && dynamic.sections.length > 0) {
    return (
      <div className="w-full bg-white dark:bg-slate-900">
        <SiteHeader headerConfig={dynamic.headerConfig} themeSettings={dynamic.themeSettings} />
        <HomepageRenderer sections={dynamic.sections} themeSettings={dynamic.themeSettings} />
        <NewFooter />
      </div>
    );
  }

  // Logged-out visitors see the OTO Voice homepage (GB-47). Logged-in routing is unchanged (HomeOrRedirect).
  return <HomeVoice />;
}

export default Home;
