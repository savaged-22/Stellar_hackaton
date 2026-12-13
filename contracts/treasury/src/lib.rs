#![no_std]
use soroban_sdk::{contract, contractimpl, contracttype, symbol_short, token, Address, Env, Symbol};

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    Token,
    KycDonor(Address),
    CampaignBalance(Symbol),
    DonorTotal(Address),
    TotalRaised,
}

#[contract]
pub struct TreasuryContract;

#[contractimpl]
impl TreasuryContract {
    /// Inicializa la tesoreria de la Fundacion Semillas de Amor.
    pub fn initialize(env: Env, admin: Address, token: Address) {
        if env.storage().instance().has(&DataKey::Admin) {
            panic!("already initialized");
        }
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::TotalRaised, &0i128);
    }

    /// Registra a un donante verificado por KYC (SEP-12) en la tesoreria.
    pub fn register_kyc_donor(env: Env, donor: Address, kyc_id: Symbol) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        admin.require_auth();

        env.storage()
            .persistent()
            .set(&DataKey::KycDonor(donor.clone()), &kyc_id);

        env.events()
            .publish((symbol_short!("kyc_reg"), donor), kyc_id);
    }

    /// Recibe una donacion trazable hacia una campana especifica (solo donantes KYC).
    pub fn donate(env: Env, donor: Address, campaign_id: Symbol, amount: i128) {
        if amount <= 0 {
            panic!("amount must be positive");
        }
        donor.require_auth();

        let is_kyc = env
            .storage()
            .persistent()
            .has(&DataKey::KycDonor(donor.clone()));
        if !is_kyc {
            panic!("donor not kyc verified");
        }

        let token_addr: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .expect("not initialized");
        let token_client = token::Client::new(&env, &token_addr);
        token_client.transfer(&donor, &env.current_contract_address(), &amount);

        let prev_campaign: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::CampaignBalance(campaign_id.clone()))
            .unwrap_or(0);
        env.storage()
            .persistent()
            .set(&DataKey::CampaignBalance(campaign_id.clone()), &(prev_campaign + amount));

        let prev_donor: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::DonorTotal(donor.clone()))
            .unwrap_or(0);
        env.storage()
            .persistent()
            .set(&DataKey::DonorTotal(donor.clone()), &(prev_donor + amount));

        let total: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalRaised)
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&DataKey::TotalRaised, &(total + amount));

        env.events()
            .publish((symbol_short!("donation"), campaign_id, donor), amount);
    }

    /// Retira fondos de una campana hacia un destinatario o contrato Escrow (solo admin).
    pub fn withdraw(env: Env, recipient: Address, campaign_id: Symbol, amount: i128) {
        if amount <= 0 {
            panic!("amount must be positive");
        }
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("not initialized");
        admin.require_auth();

        let current_balance: i128 = env
            .storage()
            .persistent()
            .get(&DataKey::CampaignBalance(campaign_id.clone()))
            .unwrap_or(0);
        if current_balance < amount {
            panic!("insufficient campaign balance");
        }

        let token_addr: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .expect("not initialized");
        let token_client = token::Client::new(&env, &token_addr);
        token_client.transfer(&env.current_contract_address(), &recipient, &amount);

        env.storage()
            .persistent()
            .set(&DataKey::CampaignBalance(campaign_id.clone()), &(current_balance - amount));

        env.events()
            .publish((symbol_short!("withdraw"), campaign_id, recipient), amount);
    }

    pub fn is_kyc_verified(env: Env, donor: Address) -> bool {
        env.storage().persistent().has(&DataKey::KycDonor(donor))
    }

    pub fn get_campaign_balance(env: Env, campaign_id: Symbol) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::CampaignBalance(campaign_id))
            .unwrap_or(0)
    }

    pub fn get_donor_total(env: Env, donor: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&DataKey::DonorTotal(donor))
            .unwrap_or(0)
    }

    pub fn get_total_raised(env: Env) -> i128 {
        env.storage()
            .instance()
            .get(&DataKey::TotalRaised)
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::Address as _,
        token::{Client as TokenClient, StellarAssetClient},
        Env,
    };

    #[test]
    fn test_kyc_donation_and_withdraw() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let donor = Address::generate(&env);
        let escrow_dest = Address::generate(&env);

        let token_admin = Address::generate(&env);
        let token_contract = env.register_stellar_asset_contract_v2(token_admin);
        let token_id = token_contract.address();
        let sac = StellarAssetClient::new(&env, &token_id);
        let token_client = TokenClient::new(&env, &token_id);
        sac.mint(&donor, &1_000);

        let contract_id = env.register(TreasuryContract, ());
        let client = TreasuryContractClient::new(&env, &contract_id);

        client.initialize(&admin, &token_id);
        client.register_kyc_donor(&donor, &symbol_short!("KYC001"));
        assert!(client.is_kyc_verified(&donor));

        let campaign = symbol_short!("NUTRICION");
        client.donate(&donor, &campaign, &400);

        assert_eq!(client.get_campaign_balance(&campaign), 400);
        assert_eq!(client.get_donor_total(&donor), 400);
        assert_eq!(client.get_total_raised(), 400);
        assert_eq!(token_client.balance(&donor), 600);

        client.withdraw(&escrow_dest, &campaign, &250);
        assert_eq!(client.get_campaign_balance(&campaign), 150);
        assert_eq!(token_client.balance(&escrow_dest), 250);
    }

    #[test]
    #[should_panic(expected = "donor not kyc verified")]
    fn test_rejects_unverified_donor() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let donor = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let token_id = env.register_stellar_asset_contract_v2(token_admin).address();

        let contract_id = env.register(TreasuryContract, ());
        let client = TreasuryContractClient::new(&env, &contract_id);

        client.initialize(&admin, &token_id);
        client.donate(&donor, &symbol_short!("EDUCACION"), &100);
    }
}
