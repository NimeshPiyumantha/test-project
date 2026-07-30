import { Module } from '@nestjs/common';
import { IndustryModule } from '../industry/industry.module';
import { MembershipService } from './membership.service';

/**
 * Building block for user/provider onboarding (membership-number minting).
 * CounterService comes from the global CounterModule; IndustryService is imported
 * for the organisation-user industry-code suffix.
 */
@Module({
  imports: [IndustryModule],
  providers: [MembershipService],
  exports: [MembershipService],
})
export class MembershipModule {}
