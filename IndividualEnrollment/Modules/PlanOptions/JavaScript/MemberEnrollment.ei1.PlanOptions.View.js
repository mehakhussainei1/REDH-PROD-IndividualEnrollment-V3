define("MemberEnrollment.ei1.PlanOptions.View", [
  "PageType.Base.View",
  "PlanOptions.tpl",
  "MemberEnrollment.ei1.PlanOptions.Model",
  "Utils",
  "jQuery"
], function (
  PageTypeBaseView,
  PlanOptions_tpl,
  PlanOptionsModel,
  Utils,
  jQuery
) {
  "use strict";

  return PageTypeBaseView.PageTypeBaseView.extend({

    template: PlanOptions_tpl,

    initialize: function initialize() {
      /**
       * this.model: Instance of the PlanOptionsModel to handle backend SuiteScript communication.
       * this.allItems: Local storage for the raw list of items fetched from the Items API.
       */
      this.model = new PlanOptionsModel();
      this.allItems = [];
    },

    beforeShowContent: function () {
      var self = this;
      var container = this.options.container;
      var userProfile = container.getComponent("UserProfile");
      var cart = container.getComponent("Cart");


      if (cart) {
        cart.getLines().then(function (lines) {
          for (var i = 0; i < lines.length; i++) {
            cart.removeLine({
              line_id: lines[i].internalid
            });
          }
        });
      }

      return userProfile.getUserProfile()
        .then(function (user) {
          /**
           * self.userInternalId: The NetSuite internal ID of the logged-in user.
           * dobField: The specific custom field object from NetSuite containing the user's Date of Birth.
           */
          self.userInternalId = user.internalid;

          // Extract the DOB field from the user's profile custom fields
          var dobField = user.customfields.find(function (field) {
            return field.id === "custentity_dob";
          });

          if (!dobField || !dobField.value) {
            console.error("DOB not found");
            return;
          }

          // Calculate age by comparing DOB year with current year and adjusting for the current month/day
          var dob = new Date(dobField.value);
          var today = new Date();
          self.userAge = today.getFullYear() - dob.getFullYear();

          var monthDiff = today.getMonth() - dob.getMonth();
          if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < dob.getDate())) {
            self.userAge--;
          }

          /**
           * self.broker: Broker ID stored in session storage during the entry flow.
           * self.uniqueidentifier: Category URL fragment (e.g., 'standard-plans') used to target the Items API.
           */
          self.broker = sessionStorage.getItem("broker_id");
          self.uniqueidentifier = sessionStorage.getItem("unique_identifier");
          if (self.uniqueidentifier == 'primary' || self.uniqueidentifier == 'secondary' || self.uniqueidentifier == 'tertiary') {
            self.uniqueidentifier = self.uniqueidentifier;
          } else {
            self.uniqueidentifier = 'primary';
          }

          // Step 1: Fetch backend logic (Age Band, Coverage Tier, Dependents) from NetSuite Model
          return self.model.fetch({
            data: {
              userInternalId: self.userInternalId,
              userAge: self.userAge,
              broker: self.broker
            }
          });
        })
        .then(function () {
          // Step 2: Fetch raw items from the Commerce API category endpoint
          return self.fetchItemsFromCategory();
        })
        .then(function (items) {
          // Step 3: Populate local variables and model with the fetched items
          self.allItems = items || [];
          self.model.set("allItems", self.allItems);
        });
    },

    /**
     * fetchItemsFromCategory: Reaches out to the native NetSuite Items API.
     * url: The API endpoint built with fieldsets and category filtering.
     */
    fetchItemsFromCategory: function () {
      var self = this;
      var url = "/api/items?fieldset=details&commercecategoryurl=/" + self.uniqueidentifier;

      return fetch(url)
        .then(function (response) {
          if (!response.ok) {
            throw new Error("Network response was not ok");
          }
          return response.json();
        })
        .then(function (data) {
          return data.items || [];
        })
        .catch(function (error) {
          console.error("Error fetching items:", error);
          return [];
        });
    },

    /**
     * getFilteredItems: Orchestrates the filtering of items.
     * attributes: Data returned from the backend SuiteScript model.
     * vendorNameFromNetsuite / vendorIdFromNetsuite: Variables holding backend-mapped vendor data.
     * ageBand / coverageTier: Criteria used to match plans against the user's calculated profile.
     * brokerId: The ID of the current session broker.
     */
    getFilteredItems: function () {

      var attributes = this.model.attributes || {};
      var items = this.model.get("allItems") || [];

      var ageBand = String(attributes.ageBand);
      var coverageTier = String(attributes.coverageTier);
      var brokerId = String(this.broker);
      var vendorNameFromNetsuite = String(attributes.vendorname);
      var type = this.uniqueidentifier; // primary / secondary / tertiary

      if (!ageBand || !coverageTier) return [];

      function getValue(field) {
        if (!field) return "";

        if (Array.isArray(field)) {
          return String(field[0]?.internalid || field[0] || "");
        }

        if (typeof field === "object") {
          return String(field.internalid || "");
        }

        return String(field);
      }

      function brokerMatch(field) {
        if (!field) return false;

        // multi-select string: "313828 Reef, 311010 Indipop"
        if (typeof field === "string") {
          return field.split(",").some(function (b) {
            return b.trim().startsWith(vendorNameFromNetsuite);
          });
        }

        // array case
        if (Array.isArray(field)) {
          return field.some(function (b) {
            return String(b.internalid || b) === vendorNameFromNetsuite;
          });
        }

        return false;
      }

      var filtered = items.filter(function (item) {

        var age = getValue(item.custitem_ei1_age_band);
        var tier = getValue(item.custitem_ei1_fam_tier_comp_code);
        var vendorField = item.custitem_ei1_broker;

        // STEP 1: age + tier match (always required)
        if (age !== ageBand || tier !== coverageTier) return false;

        // STEP 2: plan type logic
        if (type === "primary") {
          // standard → no vendor
          return !vendorField || vendorField === "" || vendorField === "&nbsp;";
        }

        // reef + custom → match broker
        return brokerMatch(vendorField);
      });

      // STEP 3: sorting
      var isReefBroker = (brokerId === "313828");

      filtered.sort(function (a, b) {

        var nameA = (a.storedisplayname2 || "").toLowerCase();
        var nameB = (b.storedisplayname2 || "").toLowerCase();

        // push Starter to end for reef
        if (isReefBroker) {
          if (nameA === "starter") return 1;
          if (nameB === "starter") return -1;
        }

        return parseFloat(a.pricelevel5 || 0) - parseFloat(b.pricelevel5 || 0);
      });

      // STEP 4: format
      return filtered.map(function (item) {

        var pdfURL = item.custitem_ei1_pdf_url;


        if (brokerId === "311010" && type === "tertiary") {
          pdfURL = item.custitem_ei1_summary_benefits;
        }

        return {
          itemid: item.storedisplayname2,
          itemDescription: item.storedescription,
          onlinePrice: item.pricelevel5_formatted,
          internalid: item.internalid,
          pdfURL: pdfURL
        };
      });
    },

    getContext: function () {
      /**
       * filteredItems: The final list of plans to be rendered on the UI.
       * Return object: structured for the Handlebars template context (data.items).
       */
      var attributes = this.model.attributes || {};
      var filteredItems = this.getFilteredItems();

      return {
        dependents: attributes.dependents || [],
        data: {
          items: filteredItems
        }
      };
    }

  });
});
