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
        if (seo) {
          applySeoSettingsToDocument(seo, { sections: homepage?.sections || [] });
        } else if (
          !(
            homepage?.published === true &&
            Array.isArray(homepage?.sections) &&
            homepage.sections.length > 0
          )
        ) {
          applySeoSettingsToDocument(DEFAULT_HOME_DOCUMENT_SEO, { sections: homepage?.sections || [] });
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
        applySeoSettingsToDocument(DEFAULT_HOME_DOCUMENT_SEO, { sections: [] });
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

  return (
    <div className="w-full bg-white dark:bg-slate-900">
      <Navbar />
      <NewHeroSection />
      <WhyOtodialSection />
      <FreeUSNumberSection />
      <OtpVerificationSection />
      <NewFeaturesSection />
      <NewHowItWorks />
      <NewPricingSection />
      <FairUseSection />

      <BuiltForSection />
      <UseCasesSection />

      <HomeConfidenceStrip />

      <FaqSection />

      <section className="relative py-20 md:py-24 px-4 bg-gradient-to-br from-indigo-700 via-indigo-700 to-purple-800 overflow-hidden">
        <div aria-hidden className="absolute inset-0 pointer-events-none">
          <div className="absolute -top-32 -right-32 w-[28rem] h-[28rem] bg-white/10 rounded-full blur-3xl" />
          <div className="absolute -bottom-32 -left-32 w-[28rem] h-[28rem] bg-purple-300/14 rounded-full blur-3xl" />
        </div>
        <div className="max-w-4xl mx-auto text-center relative">
          <h2 className="text-3xl md:text-5xl font-bold text-white mb-5 tracking-tight leading-tight">
            Launch your free US virtual number today
          </h2>
          <p className="text-base md:text-xl text-indigo-100/96 mb-9 leading-relaxed max-w-2xl mx-auto">
            Cold callers, agencies, freelancers, and remote reps trust OTODIAL for honest US numbering, pragmatic telecom
            credit billing, instant browser onboarding, and the Unlimited outbound calling tier when quotas demand it.
          </p>
          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <PrefetchLink
              to="/signup"
              className="inline-flex items-center justify-center px-8 py-4 bg-white text-indigo-800 font-semibold rounded-xl hover:bg-indigo-50 transition-all duration-200 shadow-xl"
            >
              Start Calling Now
              <svg className="w-5 h-5 ml-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
              </svg>
            </PrefetchLink>
            <PrefetchLink
              to="/billing"
              className="inline-flex items-center justify-center px-8 py-4 bg-transparent text-white font-semibold rounded-xl border-2 border-white/80 hover:bg-white hover:text-indigo-800 transition-all duration-200"
            >
              View Pricing
            </PrefetchLink>
            <PrefetchLink
              to="/free-us-virtual-number"
              className="inline-flex items-center justify-center px-8 py-4 bg-transparent text-white font-semibold rounded-xl border-2 border-white/80 hover:bg-white hover:text-indigo-800 transition-all duration-200"
            >
              Free US Virtual Number
            </PrefetchLink>
          </div>
        </div>
      </section>

      <NewFooter />
    </div>
  );
}

export default Home;
