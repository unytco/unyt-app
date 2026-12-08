import { TagFilter } from "../../../types/templates";
import { connectionService } from "../../client/connection-service";
import { retryOnDHTPropagation } from "../../dht-retry";

export interface CodeTemplate {
  title: string;
  execution_code: Uint8Array;
  agreement_definition_input: any;
  runtime_input_signature: {
    type: string;
    properties: Record<string, any>;
    required: string[];
  };
  output_signature: {
    type: string;
    properties: Record<string, any>;
    required: string[];
  };
  tags: TagFilter[];
  id?: string;
}

export interface SmartAgreementInput {
  title: string;
  description: string;
  code_template: string;
  inputs?: Record<string, any>;
}

export class RAVEAgreementService {
  constructor() {}

  async getCodeTemplates() {
    return await connectionService.enqueueZomeCall({
      cap_secret: null,
      role_name: "alliance",
      zome_name: "transactor",
      fn_name: "get_code_templates_lib",
      payload: null,
    });
  }

  async createCodeTemplate(template: CodeTemplate) {
    return await retryOnDHTPropagation(
      () =>
        connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "create_code_template",
          payload: template,
        }),
      "RAVEAgreementService.createCodeTemplate"
    );
  }

  async createSmartAgreement(input: SmartAgreementInput) {
    return await retryOnDHTPropagation(
      () =>
        connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "create_smart_agreement",
          payload: input,
        }),
      "RAVEAgreementService.createSmartAgreement"
    );
  }

  async createCommonRAVEAgreements() {
    // Get existing templates
    const templates = await this.getCodeTemplates();

    // Define the required RAVE agreements
    const requiredAgreements = [
      {
        title: "Purchase of Units",
        description: "RAVE agreement for handling unit purchases",
        templateTitle: "_lane_credit_limit_adjustment_unyt",
      },
      {
        title: "Redemption of Units",
        description: "RAVE agreement for handling unit redemptions",
        templateTitle: "_lane_bridging_unyt",
      },
      {
        title: "Proof of Service",
        description: "RAVE agreement for handling service proofs",
        templateTitle: "_lane_proof_of_service",
      },
    ];

    const agreementIds: Record<string, string> = {};

    // Create agreements from templates
    for (const agreement of requiredAgreements) {
      const template = templates.find((t: CodeTemplate) => t.title === agreement.templateTitle);

      if (!template) {
        throw new Error(`Template ${agreement.templateTitle} not found`);
      }

      const agreementId = await this.createSmartAgreement({
        title: agreement.title,
        description: agreement.description,
        code_template: template.id!,
      });

      agreementIds[agreement.templateTitle] = agreementId;
    }

    return agreementIds;
  }

  /**
   * Fetch the first available agreement for each lane RAVE template.
   * Returns an object with keys: credit_limit_adjustment, bridging_agreement, proof_of_service
   */
  async getCommonRAVEAgreements(): Promise<{
    credit_limit_adjustment: string;
    bridging_agreement: string;
    proof_of_service: string;
  }> {
    const templates = await this.getCodeTemplates();
    console.log("Fetched code templates:", templates);
    const result: any = {
      credit_limit_adjustment: "",
      bridging_agreement: "",
      proof_of_service: "",
    };
    const mapping = {
      credit_limit_adjustment: "_lane_credit_limit_adjustment_unyt",
      bridging_agreement: "_lane_bridging_unyt",
      proof_of_service: "_lane_proof_of_service",
    };
    console.log("Fetching RAVE agreements for templates:", mapping, templates);
    for (const key of Object.keys(mapping)) {
      const template = templates.find((t: any) => t.title === (mapping as any)[key]);
      if (template) {
        const agreements = await connectionService.enqueueZomeCall({
          cap_secret: null,
          role_name: "alliance",
          zome_name: "transactor",
          fn_name: "get_smart_agreements_for_code_template",
          payload: template.id,
        });
        console.log(
          `Found ${agreements.length} agreements for template ${template.title}: `,
          agreements
        );
        if (agreements && agreements.length > 0) {
          result[key] = agreements[0].id;
        }
      }
    }
    return result;
  }
}
